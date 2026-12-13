"""Seeded synthetic source data for the Merge data agent.

Writes raw source tables (all VARCHAR, like a landing zone) into
warehouse/merge.duckdb, schema `raw`. Every run with the same SEED produces
identical data.

The data is shaped to look like the systems Merge would really have:
  app DB (customers, subscriptions, product activations, linked-account CDC
  log, sync runs, issues), Merge Link frontend events, Agent Handler tool
  calls, Gateway request logs, a billing system, and Salesforce.

Two kinds of things are deliberately put in the data:

PLANTED STORIES (what the agent should be able to find)
  S1  Workday relink spike: a simulated Workday auth change on 2026-09-15
      breaks connections until a fix ships on 2026-10-21. Workday also
      converts worse in Merge Link (tenant-domain / permission errors).
  S2  Halcyon Payroll (enterprise) drifts toward churn from 2026-09-01:
      accounts deleted, relinks and sync failures rise.
  S3  Quillstack moves Gateway traffic to bring-your-own-key on 2026-10-01:
      token volume rises while Gateway net revenue falls.
  S4  Compliance-tool customers with heavy HRIS + ticketing usage and no
      Agent Handler (cross-sell candidates).
  S5  Billing system counted Brightline Benefits' test accounts in its
      Sep and Oct 2026 Unified invoices (over-billing).

SOURCE DEFECTS (what the dbt tests exist to catch; see
scripts/check_tests_can_fail.py, which proves each one is present)
  D1  CDC log re-delivers ~1.5% of linked-account events (same event_id).
  D2  integration_slug arrives as 'Workday', ' WORKDAY ', or the legacy
      alias 'successfactors'.
  D3  Status flaps logged at an identical timestamp (ordered only by lsn).
  D4  Merge Link beacons are re-sent (~2% duplicate event_id) and some
      intermediate steps are lost (~3%).
  D5  Sync-run clocks skew: a few runs finish before they start.
  D6  Gateway retries are logged twice with the same request_id (~1%).
  D7  Salesforce has duplicate account records for some customers.
  D8  Merge's internal sandbox org shows up in Agent Handler and Gateway
      logs (environment = 'sandbox').
"""

from __future__ import annotations

import csv
import math
import random
from bisect import bisect_right
from collections import defaultdict
from datetime import date, datetime, time, timedelta
from pathlib import Path

import duckdb

SEED = 7
ROOT = Path(__file__).resolve().parents[1]
DB_PATH = ROOT / "warehouse" / "merge.duckdb"
CSV_DIR = ROOT / "warehouse" / "raw_csv"
SEED_CSV = ROOT / "dbt" / "seeds" / "integrations.csv"

HISTORY_START = date(2025, 12, 1)
WINDOW_START = date(2026, 6, 1)
WINDOW_END = date(2026, 11, 30)
DAYS = [WINDOW_START + timedelta(d) for d in range((WINDOW_END - WINDOW_START).days + 1)]

WORKDAY_INCIDENT = (date(2026, 9, 15), date(2026, 10, 20))
WORKDAY_FIX = date(2026, 10, 21)
HALCYON_DRIFT = date(2026, 9, 1)
QUILLSTACK_BYOK = date(2026, 10, 1)
OPENAI_OUTAGE = (datetime(2026, 8, 12, 9), datetime(2026, 8, 12, 15))

rng = random.Random(SEED)

# ---------------------------------------------------------------- reference
INTEGRATION_WEIGHTS = {
    "workday": 3, "bamboohr": 4, "rippling": 3, "adp_workforce_now": 2, "gusto": 3,
    "hibob": 2, "sap_successfactors": 1, "ukg_pro": 1,
    "greenhouse": 4, "lever": 3, "ashby": 2, "workable": 2,
    "netsuite": 3, "quickbooks_online": 4, "xero": 3, "sage_intacct": 1,
    "salesforce": 5, "hubspot": 4, "pipedrive": 1,
    "jira": 4, "zendesk": 3, "linear": 2, "servicenow": 1,
    "google_drive": 4, "sharepoint": 3, "box": 2, "dropbox": 2,
}
INTEGRATIONS_BY_CATEGORY: dict[str, list[str]] = defaultdict(list)
DISPLAY_NAME: dict[str, str] = {}
with SEED_CSV.open() as f:
    for row in csv.DictReader(f):
        INTEGRATIONS_BY_CATEGORY[row["category"]].append(row["integration_slug"])
        DISPLAY_NAME[row["integration_slug"]] = row["display_name"]

USE_CASES = {
    "hr_tech": ["hris", "ats"],
    "spend_management": ["hris", "accounting"],
    "compliance": ["hris", "ticketing", "filestorage"],
    "revenue_tools": ["crm"],
    "ai_assistant": ["filestorage", "ticketing", "crm"],
    "recruiting": ["ats", "hris"],
}
SUFFIX = {
    "hr_tech": ["People", "HR", "Workforce", "Culture"],
    "spend_management": ["Pay", "Spend", "Ledger", "Expense"],
    "compliance": ["Trust", "Comply", "Audit", "Secure"],
    "revenue_tools": ["Revenue", "Pipeline", "Deals", "Sales"],
    "ai_assistant": ["AI", "Labs", "Copilot", "Intelligence"],
    "recruiting": ["Talent", "Hire", "Recruit", "Jobs"],
}
PREFIX = [
    "Acorn", "Alder", "Amber", "Apex", "Arbor", "Aster", "Atlas", "Beacon", "Birch", "Bloom",
    "Cedar", "Cinder", "Clover", "Cobalt", "Copper", "Crest", "Ember", "Fern", "Flint", "Gale",
    "Granite", "Harbor", "Haven", "Helix", "Indigo", "Iris", "Juniper", "Keystone", "Kestrel",
    "Lark", "Linden", "Lumen", "Maple", "Mosaic", "Northlight", "Oakridge", "Onyx", "Orbit",
    "Pine", "Pioneer", "Prism", "Quarry", "Raven", "Ridge", "Sable", "Sage", "Slate", "Sparrow",
    "Spruce", "Summit", "Tidal", "Timber", "Vale", "Vector", "Willow", "Zephyr",
]
OWNERS_ENT = ["Avery Chen", "Jordan Patel"]
OWNERS_MID = ["Sam Rivera", "Taylor Brooks", "Morgan Lee"]

MODELS = {  # illustrative synthetic prices, USD per 1M tokens (input, output)
    "anthropic/claude-sonnet": (3.00, 15.00),
    "anthropic/claude-haiku": (0.80, 4.00),
    "openai/gpt-large": (2.50, 10.00),
    "openai/gpt-mini": (0.15, 0.60),
    "google/gemini-pro": (1.25, 10.00),
    "google/gemini-flash": (0.10, 0.40),
    "mistral/mistral-large": (2.00, 6.00),
}
GATEWAY_MARKUP = 0.05
BYOK_FEE_PER_M_TOKENS = 0.05
AH_PRICE_PER_CREDIT = 0.012

AH_CONNECTORS = {
    "slack": (5, [("post_message", "write"), ("search_messages", "read"), ("list_channels", "read")]),
    "jira": (4, [("create_issue", "write"), ("search_issues", "read"), ("update_issue", "write")]),
    "salesforce": (3, [("query_records", "read"), ("update_opportunity", "write")]),
    "github": (3, [("search_code", "read"), ("create_issue", "write")]),
    "google_drive": (3, [("search_files", "read"), ("read_file", "read")]),
    "hubspot": (2, [("get_contact", "read"), ("create_note", "write")]),
    "notion": (2, [("search_pages", "read"), ("create_page", "write")]),
    "zendesk": (2, [("get_ticket", "read"), ("add_comment", "write")]),
    "linear": (1, [("create_issue", "write"), ("list_issues", "read")]),
}
TOOL_PACKS = ["support-agent", "sales-agent", "eng-agent", "internal-search"]


def wchoice(items, weights):
    return rng.choices(items, weights=weights, k=1)[0]


def rand_ts(day: date, start_hour=0, end_hour=24) -> datetime:
    secs = rng.randint(start_hour * 3600, end_hour * 3600 - 1)
    return datetime.combine(day, time()) + timedelta(seconds=secs)


def rand_day(a: date, b: date) -> date:
    return a + timedelta(rng.randint(0, (b - a).days))


def poissonish(lam: float) -> int:
    if lam <= 0:
        return 0
    return max(0, int(round(rng.gauss(lam, math.sqrt(lam)))))


def fmt(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, datetime):
        return v.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(v, date):
        return v.isoformat()
    if isinstance(v, float):
        return f"{v:.6f}"
    return str(v)


# ---------------------------------------------------------------- customers
customers = []  # dicts


def make_customer(cid, name, use_case, plan, **kw):
    created = {
        "enterprise": rand_day(date(2023, 3, 1), date(2025, 6, 1)),
        "professional": rand_day(date(2023, 9, 1), date(2025, 10, 1)),
        "launch": rand_day(date(2024, 6, 1), date(2026, 3, 1)),
        "free": rand_day(date(2025, 1, 1), date(2026, 5, 1)),
    }[plan]
    c = dict(customer_id=cid, name=name, use_case=use_case, plan=plan, created=created,
             unified=True, agent_handler=False, gateway=False, ah_start=None, gw_start=None,
             byok=False, upgrade_on=None, special=None)
    c.update(kw)
    return c


specials = [
    make_customer("cus_0001", "Halcyon Payroll", "spend_management", "enterprise", special="halcyon"),
    make_customer("cus_0002", "Quillstack", "ai_assistant", "professional", special="quillstack",
                  gateway=True, gw_start=date(2026, 4, 1), agent_handler=True, ah_start=date(2026, 4, 15)),
    make_customer("cus_0003", "Brightline Benefits", "hr_tech", "professional", special="brightline"),
]
customers.extend(specials)
used_names = {c["name"] for c in customers}

plan_pool = ["free"] * 30 + ["launch"] * 55 + ["professional"] * 40 + ["enterprise"] * 22
rng.shuffle(plan_pool)
use_case_list = list(USE_CASES)
use_case_w = [3, 3, 3, 2, 3, 2]
for i, plan in enumerate(plan_pool, start=4):
    uc = wchoice(use_case_list, use_case_w)
    while True:
        name = f"{rng.choice(PREFIX)} {rng.choice(SUFFIX[uc])}"
        if name not in used_names:
            used_names.add(name)
            break
    customers.append(make_customer(f"cus_{i:04d}", name, uc, plan))

# product adoption, plan upgrades, cross-sell group (S4)
upgrade_candidates = [c for c in customers if c["plan"] == "launch"]
for c in rng.sample(upgrade_candidates, 6):
    c["upgrade_on"] = rand_day(date(2026, 7, 1), date(2026, 10, 31))

for c in customers:
    if c["special"]:
        continue
    uc, plan = c["use_case"], c["plan"]
    if uc == "ai_assistant" and rng.random() < 0.35:
        c["unified"] = False  # AI-native customers that only use the agent products
    ah_p = {"ai_assistant": 0.8, "compliance": 0.0}.get(uc, 0.25)
    if plan == "free":
        ah_p *= 0.3
    if uc == "compliance" and plan in ("launch", "free"):
        ah_p = 0.3  # small compliance customers may have it; the big ones (S4) do not
    if rng.random() < ah_p or not c["unified"]:
        c["agent_handler"] = True
        c["ah_start"] = rand_day(date(2026, 3, 1), date(2026, 10, 31))
    gw_p = 0.7 if uc == "ai_assistant" else 0.12
    if plan == "free":
        gw_p *= 0.3
    if rng.random() < gw_p:
        c["gateway"] = True
        c["gw_start"] = rand_day(date(2026, 3, 1), date(2026, 10, 15))
        c["byok"] = rng.random() < 0.1

internal = make_customer("cus_merge_sandbox", "Merge Internal Sandbox", "ai_assistant", "enterprise",
                         unified=False, agent_handler=True, gateway=True,
                         ah_start=date(2026, 3, 1), gw_start=date(2026, 3, 1))
internal["created"] = date(2023, 1, 1)


def plan_on(c, d: date) -> str:
    if c["upgrade_on"] and d >= c["upgrade_on"]:
        return "professional"
    return c["plan"]


# ---------------------------------------------------------------- linked accounts
class Acct:
    __slots__ = ("id", "cust", "slug", "raw_slug_style", "is_test", "created_ts", "events",
                 "month_end_status", "abandoned")

    def __init__(self, aid, cust, slug, is_test, created_ts):
        self.id, self.cust, self.slug, self.is_test, self.created_ts = aid, cust, slug, is_test, created_ts
        self.events: list[tuple[datetime, str]] = []
        self.month_end_status: dict[date, str] = {}
        self.abandoned = False
        r = rng.random()
        if slug == "sap_successfactors" and r < 0.35:
            self.raw_slug_style = "alias"
        elif r < 0.85:
            self.raw_slug_style = "canonical"
        elif r < 0.95:
            self.raw_slug_style = "title"
        else:
            self.raw_slug_style = "upper_padded"

    def raw_slug(self):  # D2
        s = self.raw_slug_style
        if s == "alias":
            return "successfactors"
        if s == "title":
            return DISPLAY_NAME[self.slug].replace(" ", "")
        if s == "upper_padded":
            return f" {self.slug.upper()} "
        return self.slug


accounts: list[Acct] = []
acct_seq = 0


def new_account(c, slug, is_test, created_ts):
    global acct_seq
    acct_seq += 1
    a = Acct(f"la_{acct_seq:06d}", c, slug, is_test, created_ts)
    accounts.append(a)
    return a


def pick_integration(c):
    cats = USE_CASES[c["use_case"]]
    if c["special"] == "halcyon":
        cats = ["hris", "accounting"]
    cat = rng.choice(cats)
    slugs = INTEGRATIONS_BY_CATEGORY[cat]
    return wchoice(slugs, [INTEGRATION_WEIGHTS[s] for s in slugs])


def target_accounts(c):
    if c["special"] == "halcyon":
        return 115
    if c["special"] == "brightline":
        return 30
    lo, hi = {"free": (1, 3), "launch": (3, 18), "professional": (20, 45), "enterprise": (50, 120)}[c["plan"]]
    n = rng.randint(lo, hi)
    if c["use_case"] == "compliance" and c["plan"] in ("professional", "enterprise"):
        n = int(n * 1.3)  # S4: heavy HRIS + ticketing users
    return n


# link sessions (frontend events) are produced while creating in-window accounts
link_events = []  # dicts
session_seq = 0

STEPS = ["opened", "integration_selected", "credentials_submitted", "linked", "first_sync_complete"]


def simulate_session(c, day: date):
    """One Merge Link session. Returns an Acct if credentials were submitted."""
    global session_seq
    session_seq += 1
    sid = f"ls_{session_seq:06d}"
    t = rand_ts(day, 8, 20)
    slug = pick_integration(c)
    evs = [("opened", t, None, None, None)]
    acct = None
    if rng.random() < 0.90:
        t += timedelta(seconds=rng.randint(5, 90))
        evs.append(("integration_selected", t, slug, None, None))
        if rng.random() < 0.82:
            t += timedelta(seconds=rng.randint(30, 600))
            acct = new_account(c, slug, False, t)
            acct.events.append((t, "INCOMPLETE"))
            link_ok = rng.random() < (0.55 if slug == "workday" else 0.88)
            err = None
            if not link_ok:
                err = (wchoice(["invalid_tenant_domain", "insufficient_permissions"], [3, 2]) if slug == "workday"
                       else wchoice(["invalid_credentials", "insufficient_permissions", "mfa_timeout"], [3, 2, 1]))
            evs.append(("credentials_submitted", t, slug, acct.id, err))
            if link_ok:
                t += timedelta(seconds=rng.randint(3, 40))
                acct.events.append((t, "COMPLETE"))  # same calendar day as INCOMPLETE
                evs.append(("linked", t, slug, acct.id, None))
                if rng.random() < 0.98:
                    mins = rng.lognormvariate(math.log(360 if slug == "workday" else 40), 0.6)
                    evs.append(("first_sync_complete", t + timedelta(minutes=mins), slug, acct.id, None))
            else:
                acct.abandoned = True
    for step, ts, s, aid, err in evs:
        if step in ("integration_selected", "credentials_submitted") and rng.random() < 0.03:
            continue  # D4: lost beacon
        raw_s = None
        if s:
            raw_s = acct.raw_slug() if acct else s
        link_events.append(dict(session_id=sid, customer_id=c["customer_id"], step=step, event_ts=ts,
                                integration_slug=raw_s, linked_account_id=aid, error_code=err))
    return acct


for c in customers:
    if not c["unified"]:
        continue
    total = target_accounts(c)
    pre = round(total * (0.95 if c["special"] == "halcyon" else 0.6))
    earliest = max(c["created"], HISTORY_START)
    for _ in range(pre):
        t0 = rand_ts(rand_day(earliest, WINDOW_START - timedelta(1)), 8, 20)
        a = new_account(c, pick_integration(c), False, t0)
        a.events.append((t0, "INCOMPLETE"))
        if rng.random() < 0.08:
            a.abandoned = True
        else:
            a.events.append((t0 + timedelta(seconds=rng.randint(20, 300)), "COMPLETE"))
    n_tests = 6 if c["special"] == "brightline" else rng.randint(0, 3)
    for _ in range(n_tests):
        t0 = rand_ts(rand_day(earliest, WINDOW_START - timedelta(1)))
        a = new_account(c, pick_integration(c), True, t0)
        a.events += [(t0, "INCOMPLETE"), (t0 + timedelta(seconds=30), "COMPLETE")]
    # in-window growth via Merge Link sessions
    attempts = round((total - pre) / 0.62)
    for _ in range(attempts):
        simulate_session(c, rand_day(max(c["created"], WINDOW_START), WINDOW_END))

# abandoned / exploratory sessions that never reach credentials
for c in customers:
    if c["unified"]:
        for _ in range(rng.randint(0, 6)):
            global_day = rand_day(max(c["created"], WINDOW_START), WINDOW_END)
            session_seq += 1
            sid = f"ls_{session_seq:06d}"
            link_events.append(dict(session_id=sid, customer_id=c["customer_id"], step="opened",
                                    event_ts=rand_ts(global_day, 8, 20), integration_slug=None,
                                    linked_account_id=None, error_code=None))

# ---------------------------------------------------------------- daily simulation
sync_runs = []
issues = []
sync_seq = issue_seq = 0
MONTH_ENDS = {d for d in DAYS if (d + timedelta(1)).day == 1}


def relink_hazard(a: Acct, d: date) -> float:
    h = 0.0005
    if a.slug == "workday" and WORKDAY_INCIDENT[0] <= d <= WORKDAY_INCIDENT[1]:
        h = 0.008
    if a.cust["special"] == "halcyon" and d >= HALCYON_DRIFT:
        h *= 6
    return h


def delete_hazard(a: Acct, d: date, state: str) -> float:
    if state == "RELINK_NEEDED":
        return 0.01
    h = 0.0003
    if a.cust["special"] == "halcyon" and d >= HALCYON_DRIFT:
        h = 0.007
    return h


def records_for(slug):
    cat = next(k for k, v in INTEGRATIONS_BY_CATEGORY.items() if slug in v)
    return {"hris": 400, "ats": 900, "accounting": 2500, "crm": 3000, "ticketing": 1500, "filestorage": 5000}[cat]


for a in accounts:
    a.events.sort()
    state = a.events[-1][1]  # state after creation events
    created_day = a.created_ts.date()
    resolve_on = None
    open_issue = None
    perm_issue = None
    start = max(created_day, WINDOW_START)
    for d in DAYS:
        if d < start:
            continue
        if state == "DELETED":
            break
        # abandoned connections get cleaned up after ~30 days
        if state == "INCOMPLETE":
            if a.abandoned and (d - created_day).days >= 30 and rng.random() < 0.05:
                a.events.append((rand_ts(d), "DELETED"))
                state = "DELETED"
        elif state == "COMPLETE" and not a.is_test:
            if d > created_day and rng.random() < relink_hazard(a, d):
                t = rand_ts(d)
                a.events.append((t, "RELINK_NEEDED"))
                state = "RELINK_NEEDED"
                issue_seq += 1
                open_issue = dict(issue_id=f"iss_{issue_seq:06d}", linked_account_id=a.id,
                                  issue_type="relink_needed", opened_at=t, resolved_at=None)
                issues.append(open_issue)
                if rng.random() < 0.08:
                    resolve_on = None  # never fixed by the end user
                elif a.slug == "workday" and WORKDAY_INCIDENT[0] <= d <= WORKDAY_INCIDENT[1]:
                    resolve_on = d + timedelta(rng.randint(4, 20))
                    if rng.random() < 0.6:
                        resolve_on = max(resolve_on, WORKDAY_FIX + timedelta(rng.randint(0, 5)))
                else:
                    resolve_on = d + timedelta(rng.randint(1, 6))
            elif rng.random() < 0.003:  # D3: flap logged at one timestamp
                t = rand_ts(d)
                a.events.append((t, "RELINK_NEEDED"))
                a.events.append((t, "COMPLETE"))
            elif d > created_day and rng.random() < delete_hazard(a, d, state):
                a.events.append((rand_ts(d), "DELETED"))
                state = "DELETED"
        elif state == "RELINK_NEEDED":
            if resolve_on and d >= resolve_on:
                t = rand_ts(d)
                a.events.append((t, "COMPLETE"))
                state = "COMPLETE"
                open_issue["resolved_at"] = t
                open_issue = None
            elif rng.random() < delete_hazard(a, d, state):
                a.events.append((rand_ts(d), "DELETED"))
                state = "DELETED"
        # daily sync run
        if state in ("COMPLETE", "RELINK_NEEDED") and (d > created_day or a.created_ts.hour < 18):
            sync_seq += 1
            started = rand_ts(d, 0, 23)
            if state == "RELINK_NEEDED":
                status, err, recs = "FAILED", "auth_expired", 0
            else:
                fail_p = 0.08 if (a.cust["special"] == "halcyon" and d >= HALCYON_DRIFT) else 0.02
                r = rng.random()
                if r < fail_p:
                    status, err, recs = "FAILED", wchoice(["rate_limited", "upstream_5xx", "timeout"], [4, 3, 1]), 0
                elif r < fail_p + 0.007:
                    status, err = "PARTIAL", "permission_denied"
                    recs = int(records_for(a.slug) * rng.uniform(0.01, 0.2))
                else:
                    status, err = "SUCCESS", None
                    recs = int(records_for(a.slug) * rng.uniform(0.005, 0.08))
            dur = rng.uniform(20, 240) * (3 if a.slug == "workday" else 1)
            finished = started + timedelta(seconds=dur)
            if rng.random() < 0.0005:  # D5: clock skew
                finished = started - timedelta(seconds=rng.randint(1, 300))
            sync_runs.append(dict(sync_run_id=f"sr_{sync_seq:07d}", linked_account_id=a.id,
                                  started_at=started, finished_at=finished, status=status,
                                  error_type=err, records_synced=recs))
            if status == "PARTIAL" and perm_issue is None and rng.random() < 0.5:
                issue_seq += 1
                res = None if rng.random() < 0.2 else started + timedelta(days=rng.uniform(0.5, 10))
                perm_issue = dict(issue_id=f"iss_{issue_seq:06d}", linked_account_id=a.id,
                                  issue_type="missing_permissions", opened_at=started, resolved_at=res)
                issues.append(perm_issue)
            if perm_issue and perm_issue["resolved_at"] and perm_issue["resolved_at"] < started:
                perm_issue = None
        if d in MONTH_ENDS:
            a.month_end_status[d] = state

# drop issue resolutions that land after the data cut-off
CUTOFF = datetime.combine(WINDOW_END + timedelta(1), time())
for i in issues:
    if i["resolved_at"] and i["resolved_at"] >= CUTOFF:
        i["resolved_at"] = None

# ---------------------------------------------------------------- CDC log for linked accounts
cdc = []
for a in accounts:
    for order, (ts, status) in enumerate(a.events):
        cdc.append((ts, len(cdc), a, status))
cdc.sort(key=lambda r: (r[0], r[1]))
lae_rows = []
for lsn, (ts, _, a, status) in enumerate(cdc, start=1):
    row = dict(event_id=f"lae_{lsn:07d}", lsn=lsn, linked_account_id=a.id, customer_id=a.cust["customer_id"],
               integration_slug=a.raw_slug(), is_test_account=a.is_test, status=status, event_ts=ts,
               _loaded_at=ts + timedelta(minutes=rng.randint(1, 30)))
    lae_rows.append(row)
    if rng.random() < 0.015:  # D1: re-delivered
        dup = dict(row)
        dup["_loaded_at"] = row["_loaded_at"] + timedelta(hours=rng.randint(1, 12))
        lae_rows.append(dup)

# link session events: ids + duplicate beacons (D4)
link_events.sort(key=lambda e: e["event_ts"])
link_rows = []
for n, e in enumerate(link_events, start=1):
    row = dict(event_id=f"lse_{n:07d}", **e)
    link_rows.append(row)
    if rng.random() < 0.02:
        link_rows.append(dict(row))

# ---------------------------------------------------------------- Agent Handler tool calls
tool_calls = []
tc_seq = 0
conn_names = list(AH_CONNECTORS)
conn_w = [AH_CONNECTORS[k][0] for k in conn_names]
for c in customers + [internal]:
    if not c["agent_handler"]:
        continue
    base = {"free": 4, "launch": 12, "professional": 30, "enterprise": 60}[c["plan"]]
    if c["use_case"] == "ai_assistant":
        base *= 1.5
    if c is internal:
        base = 15
    packs = rng.sample(TOOL_PACKS, rng.randint(1, 3))
    agents = [f"agt_{c['customer_id'][-4:]}_{k}" for k in range(rng.randint(1, 4))]
    for d in DAYS:
        if d < c["ah_start"]:
            continue
        ramp = min(1.0, 0.3 + (d - c["ah_start"]).days / 90)
        for _ in range(poissonish(base * ramp)):
            tc_seq += 1
            conn = wchoice(conn_names, conn_w)
            tool, kind = rng.choice(AH_CONNECTORS[conn][1])
            dlp_p = 0.04 if (conn, tool) == ("google_drive", "read_file") else 0.025 if (conn, tool) == ("slack", "post_message") else 0.01
            r = rng.random()
            status = "blocked_dlp" if r < dlp_p else "error" if r < dlp_p + 0.03 else "ok"
            env = "sandbox" if (c is internal or rng.random() < 0.05) else "production"
            tool_calls.append(dict(call_id=f"tc_{tc_seq:07d}", customer_id=c["customer_id"], environment=env,
                                   agent_id=rng.choice(agents), tool_pack=rng.choice(packs), connector=conn,
                                   tool_name=tool, tool_kind=kind, status=status,
                                   latency_ms=int(rng.lognormvariate(math.log(450), 0.5)),
                                   credits=2 if kind == "write" else 1, called_at=rand_ts(d)))

# ---------------------------------------------------------------- Gateway requests
gw_rows = []
gw_seq = 0
model_names = list(MODELS)
for c in customers + [internal]:
    if not c["gateway"]:
        continue
    base = {"free": 5, "launch": 15, "professional": 35, "enterprise": 70}[c["plan"]]
    if c["use_case"] == "ai_assistant":
        base *= 1.5
    in_mean = 12000
    if c["special"] == "quillstack":
        base, in_mean = 420, 30000
    if c is internal:
        base = 10
    primary, secondary = rng.sample(model_names, 2)
    if c["special"] == "quillstack":
        primary, secondary = "anthropic/claude-sonnet", "openai/gpt-large"
    for d in DAYS:
        if d < c["gw_start"]:
            continue
        lam = base * (1.3 if (c["special"] == "quillstack" and d >= QUILLSTACK_BYOK) else 1.0)
        byok = c["byok"] or (c["special"] == "quillstack" and d >= QUILLSTACK_BYOK)
        for _ in range(poissonish(lam)):
            gw_seq += 1
            ts = rand_ts(d)
            requested = primary if rng.random() < 0.75 else secondary
            served, failover = requested, False
            in_outage = OPENAI_OUTAGE[0] <= ts < OPENAI_OUTAGE[1] and requested.startswith("openai/")
            if (in_outage and rng.random() < 0.9) or rng.random() < 0.005:
                failover = True
                served = "anthropic/claude-sonnet" if requested != "anthropic/claude-sonnet" else "openai/gpt-large"
            tin = int(rng.lognormvariate(math.log(in_mean), 0.7))
            tout = int(rng.lognormvariate(math.log(900), 0.6))
            pin, pout = MODELS[served]
            cost = tin / 1e6 * pin + tout / 1e6 * pout
            if byok:
                cogs, billed = 0.0, (tin + tout) / 1e6 * BYOK_FEE_PER_M_TOKENS
            else:
                cogs, billed = cost, cost * (1 + GATEWAY_MARKUP)
            env = "sandbox" if c is internal else "production"
            row = dict(request_id=f"gw_{gw_seq:07d}", customer_id=c["customer_id"], environment=env,
                       requested_model=requested, served_model=served, provider=served.split("/")[0],
                       is_failover=failover, is_byok=byok, input_tokens=tin, output_tokens=tout,
                       provider_list_cost_usd=round(cost, 6), merge_cogs_usd=round(cogs, 6),
                       billed_usd=round(billed, 6),
                       latency_ms=int(rng.lognormvariate(math.log(1800 if failover else 1100), 0.4)),
                       requested_at=ts)
            gw_rows.append(row)
            if rng.random() < 0.01:  # D6: retry logged twice
                gw_rows.append(dict(row))

# ---------------------------------------------------------------- billing
def month_start(d: date) -> date:
    return d.replace(day=1)


invoices = []
inv_seq = 0
ah_credits = defaultdict(int)
for t in tool_calls:
    if t["environment"] == "production":
        ah_credits[(t["customer_id"], month_start(t["called_at"].date()))] += t["credits"]
gw_billed = defaultdict(float)
gw_tokens = defaultdict(int)
seen = set()
for g in gw_rows:
    if g["request_id"] in seen or g["environment"] != "production":
        continue
    seen.add(g["request_id"])
    k = (g["customer_id"], month_start(g["requested_at"].date()))
    gw_billed[k] += g["billed_usd"]
    gw_tokens[k] += g["input_tokens"] + g["output_tokens"]

accts_by_cust = defaultdict(list)
for a in accounts:
    accts_by_cust[a.cust["customer_id"]].append(a)

for me in sorted(MONTH_ENDS):
    m = month_start(me)
    for c in customers:
        plan = plan_on(c, me)
        if c["unified"]:
            qty = sum(1 for a in accts_by_cust[c["customer_id"]]
                      if not a.is_test and a.month_end_status.get(me) in ("COMPLETE", "RELINK_NEEDED"))
            if c["special"] == "brightline" and m in (date(2026, 9, 1), date(2026, 10, 1)):  # S5
                qty += sum(1 for a in accts_by_cust[c["customer_id"]]
                           if a.is_test and a.month_end_status.get(me) in ("COMPLETE", "RELINK_NEEDED"))
            amount = {"free": 0.0, "launch": 650 + 65 * max(0, qty - 10),
                      "professional": 45.0 * max(qty, 20), "enterprise": 32.0 * max(qty, 50)}[plan]
            inv_seq += 1
            invoices.append(dict(invoice_line_id=f"inv_{inv_seq:06d}", customer_id=c["customer_id"],
                                 invoice_month=m, product="unified", plan=plan, quantity=qty,
                                 amount_usd=round(float(amount), 2), issued_at=datetime.combine(me + timedelta(1), time(6))))
        if c["agent_handler"] and ah_credits.get((c["customer_id"], m)):
            q = ah_credits[(c["customer_id"], m)]
            inv_seq += 1
            invoices.append(dict(invoice_line_id=f"inv_{inv_seq:06d}", customer_id=c["customer_id"],
                                 invoice_month=m, product="agent_handler", plan=plan, quantity=q,
                                 amount_usd=round(q * AH_PRICE_PER_CREDIT, 2),
                                 issued_at=datetime.combine(me + timedelta(1), time(6))))
        if c["gateway"] and gw_tokens.get((c["customer_id"], m)):
            inv_seq += 1
            invoices.append(dict(invoice_line_id=f"inv_{inv_seq:06d}", customer_id=c["customer_id"],
                                 invoice_month=m, product="gateway", plan=plan,
                                 quantity=gw_tokens[(c["customer_id"], m)],
                                 amount_usd=round(gw_billed[(c["customer_id"], m)], 2),
                                 issued_at=datetime.combine(me + timedelta(1), time(6))))

# ---------------------------------------------------------------- app + CRM tables
app_customers, subs, activations, crm = [], [], [], []
sub_seq = 0
for c in customers + [internal]:
    app_customers.append(dict(customer_id=c["customer_id"], organization_name=c["name"],
                              primary_use_case=c["use_case"], is_internal=c is internal,
                              created_at=rand_ts(c["created"])))
    if c is internal:
        continue
    sub_seq += 1
    first_plan_end = c["upgrade_on"]
    subs.append(dict(subscription_id=f"sub_{sub_seq:05d}", customer_id=c["customer_id"], plan=c["plan"],
                     valid_from=c["created"], valid_to=first_plan_end))
    if c["upgrade_on"]:
        sub_seq += 1
        subs.append(dict(subscription_id=f"sub_{sub_seq:05d}", customer_id=c["customer_id"], plan="professional",
                         valid_from=c["upgrade_on"], valid_to=None))
for c in customers + [internal]:
    if c["unified"]:
        activations.append(dict(customer_id=c["customer_id"], product="unified", activated_at=c["created"]))
    if c["agent_handler"]:
        activations.append(dict(customer_id=c["customer_id"], product="agent_handler", activated_at=c["ah_start"]))
    if c["gateway"]:
        activations.append(dict(customer_id=c["customer_id"], product="gateway", activated_at=c["gw_start"]))

dup_crm = set(rng.sample([c["customer_id"] for c in customers if c["plan"] != "free"], 4))
for c in customers:
    if c["plan"] == "free" and rng.random() < 0.8:
        continue  # self-serve customers often never make it into Salesforce
    owner = rng.choice(OWNERS_ENT if c["plan"] == "enterprise" else OWNERS_MID)
    seg = {"enterprise": "Enterprise", "professional": "Mid-Market", "launch": "SMB", "free": "SMB"}[c["plan"]]
    region = wchoice(["NA", "EMEA", "APAC"], [6, 3, 1])
    crm.append(dict(sf_account_id=f"001{rng.randint(10**11, 10**12 - 1)}", merge_customer_id=c["customer_id"],
                    account_name=c["name"], owner_name=owner, segment=seg, region=region,
                    last_modified_at=datetime(2026, 11, rng.randint(1, 28), 12)))
    if c["customer_id"] in dup_crm:  # D7: stale duplicate record
        crm.append(dict(sf_account_id=f"001{rng.randint(10**11, 10**12 - 1)}", merge_customer_id=c["customer_id"],
                        account_name=c["name"] + " (old)", owner_name=rng.choice(OWNERS_MID), segment=seg,
                        region=region, last_modified_at=datetime(2025, rng.randint(1, 12), 3, 9)))

# ---------------------------------------------------------------- write
TABLES = {
    "app_customers": app_customers,
    "billing_subscriptions": subs,
    "app_product_activations": activations,
    "app_linked_account_events": lae_rows,
    "app_sync_runs": sync_runs,
    "app_issues": issues,
    "link_session_events": link_rows,
    "agent_handler_tool_calls": tool_calls,
    "gateway_requests": gw_rows,
    "billing_invoice_lines": invoices,
    "crm_accounts": crm,
}


def main():
    CSV_DIR.mkdir(parents=True, exist_ok=True)
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    if DB_PATH.exists():
        DB_PATH.unlink()
    con = duckdb.connect(str(DB_PATH))
    con.execute("create schema raw")
    for name, rows in TABLES.items():
        path = CSV_DIR / f"{name}.csv"
        cols = list(rows[0].keys())
        with path.open("w", newline="") as f:
            w = csv.writer(f)
            w.writerow(cols)
            for r in rows:
                w.writerow(["" if r[k] is None else fmt(r[k]) for k in cols])
        con.execute(f"create table raw.{name} as select * from read_csv('{path}', header=true, all_varchar=true)")
        print(f"raw.{name:28s} {len(rows):>9,} rows")
    con.close()


if __name__ == "__main__":
    main()
