"""Prove that every dbt test in this project can fail on this data.

A test that passes is only evidence if it could have failed. For each test this
script runs the same check against the input *before* the transform that the
test protects (raw data, or a naive version of the model) and requires that it
finds violations. If a check finds zero, the test is tautological for this data
and this script exits non-zero.

Run after `dbt build`:  python scripts/check_tests_can_fail.py
"""

import sys
from pathlib import Path

import duckdb

DB = Path(__file__).resolve().parents[1] / "warehouse" / "merge.duckdb"

CHECKS = [
    (
        "unique_stg_app__linked_account_events_event_id",
        "CDC re-delivered events in raw",
        "select count(*) - count(distinct event_id) from raw.app_linked_account_events",
    ),
    (
        "unique_stg_link__session_events_event_id",
        "re-sent Merge Link beacons in raw",
        "select count(*) - count(distinct event_id) from raw.link_session_events",
    ),
    (
        "unique_stg_gateway__requests_request_id",
        "Gateway retries logged twice in raw (production)",
        "select count(*) - count(distinct request_id) from raw.gateway_requests where environment = 'production'",
    ),
    (
        "unique_stg_crm__accounts_customer_id",
        "duplicate Salesforce records in raw",
        "select count(*) - count(distinct merge_customer_id) from raw.crm_accounts",
    ),
    (
        "relationships_fct_linked_account_daily_integration_slug",
        "linked-account slugs a naive lower(trim()) would leave unmapped",
        """select count(*) from raw.app_linked_account_events
           where lower(trim(integration_slug)) not in (select integration_slug from reference.integrations)""",
    ),
    (
        "relationships_fct_link_sessions_integration_slug",
        "Merge Link slugs a naive lower(trim()) would leave unmapped",
        """select count(*) from raw.link_session_events
           where integration_slug is not null
             and lower(trim(integration_slug)) not in (select integration_slug from reference.integrations)""",
    ),
    (
        "unique_combination_of_columns_fct_linked_account_daily",
        "duplicate account-days if the interval join used inclusive date bounds",
        """with spine as (
               select unnest(generate_series(date '2026-06-01', date '2026-11-30', interval 1 day))::date d),
           naive as (
               select s.d, i.linked_account_id
               from spine s join intervals.int_linked_account_status_intervals i
                 on s.d between i.valid_from::date and coalesce(i.valid_to::date, date '2026-11-30')
               where i.status <> 'deleted')
           select count(*) - count(distinct (linked_account_id, d)) from naive""",
    ),
    (
        "expression_is_true_fct_sync_runs_duration_seconds",
        "sync runs in raw that finish before they start",
        "select count(*) from raw.app_sync_runs where cast(finished_at as timestamp) < cast(started_at as timestamp)",
    ),
    (
        "relationships_fct_tool_calls_customer_id",
        "tool calls in raw from customers not in dim_customer (sandbox org)",
        "select count(*) from raw.agent_handler_tool_calls where customer_id not in (select customer_id from marts.dim_customer)",
    ),
    (
        "relationships_fct_llm_requests_customer_id",
        "Gateway requests in raw from customers not in dim_customer (sandbox org)",
        "select count(*) from raw.gateway_requests where customer_id not in (select customer_id from marts.dim_customer)",
    ),
    (
        "expression_is_true_fct_billing_reconciliation_account_difference (warn)",
        "invoice months where billing and the warehouse disagree",
        "select count(*) from marts.fct_billing_reconciliation where account_difference <> 0",
    ),
]


def main() -> int:
    con = duckdb.connect(str(DB), read_only=True)
    # the naive interval check needs the intermediate view under a stable name
    con.execute("create temp view _noop as select 1")
    bad = 0
    print(f"{'test':<72} {'violations in unprotected input':>32}")
    for test, what, sql in CHECKS:
        sql = sql.replace("intervals.int_linked_account_status_intervals", "intermediate.int_linked_account_status_intervals")
        n = con.execute(sql).fetchone()[0]
        flag = "" if n > 0 else "   <-- TAUTOLOGICAL: cannot fail on this data"
        bad += n == 0
        print(f"{test:<72} {n:>32,}{flag}")
        print(f"    {what}")
    if bad:
        print(f"\n{bad} test(s) could not fail on this data.")
        return 1
    print("\nEvery test guards against a defect that is really present in its input.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
