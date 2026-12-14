# Data agent for a unified-API company

An internal data agent that answers business questions about a unified-API /
AI-connectivity business: linked accounts, Merge Link conversion, sync health,
Agent Handler tool calls, Gateway LLM routing, and billing. It answers through
**governed metrics** and a **queryable metadata layer**, never by guessing SQL
against raw tables, and it shows its work: which metric, which definition, which
SQL, as of which date.

Everything runs locally from a clone in a few minutes. All data is synthetic and
every customer name is fictional.

```
generator/generate.py      seeded synthetic sources (11 raw tables, ~1M rows)
        │                  with planted business stories and planted source defects
        ▼
dbt (duckdb)               staging → intermediate → gold (12 tables)
        │                  11 tests, each proven able to fail on this data
        ▼
scripts/build_serving.py   checks docs vs data, then writes app/data/merge.duckdb:
        │                  gold tables + meta_* tables (the metadata layer)
        ▼
app/lib (TypeScript)       metric compiler + 8 tools, read-only DuckDB
   ├── mcp/server.ts       MCP server (Claude Code, Claude Desktop, Cursor)
   └── app/ (Next.js)      chat UI with an evidence panel; Claude Sonnet 5.5 tool loop
```

## Why a metadata layer

An agent is only as good as the context it has. Raw text-to-SQL gives confident,
wrong answers: "billable accounts" could be counted three different ways, and an
agent summing a daily snapshot across days produces nonsense. Here the context
is a set of ordinary tables the agent can query or join to:

| Table | Grain | Holds |
|---|---|---|
| `meta_tables` | gold table | description, grain, primary key, time column, owner, row count, date range |
| `meta_columns` | column | type, definition, allowed values for categorical columns, example values |
| `meta_relationships` | join | from/to keys, cardinality (verified), orphan rows, whether a test enforces it |
| `meta_metrics` | metric | definition, SQL expression, source model, `flow` vs `snapshot`, allowed dimensions, owner |
| `meta_dimensions` | dimension | the column or join each dimension resolves to |
| `meta_glossary` | business term | synonyms → metric / table / column, or `none` with guidance ("ARR is not governed") |
| `meta_tests`, `meta_data_quality` | test, table | last dbt build results, what each test guards against, freshness |

Definitions are written once, next to the models (`dbt/models/marts/_marts.yml`,
`metadata/metrics.yml`, `metadata/glossary.yml`), and compiled into these tables.
`build_serving.py` refuses to publish if the documentation and the data disagree:

- a gold column without a description, or a documented column that doesn't exist
- a low-cardinality text column without `allowed_values`, or data containing a value outside them
- a declared `many_to_one` join whose "one" side isn't unique
- a metric whose model, time column, dimensions or SQL expression don't resolve
- a glossary term pointing at something that doesn't exist

(While building this, the check caught three undocumented categorical columns.)

The web app's **How it works** tab makes this visible: pick a question and step
through which `meta_*` rows the agent reads, the SQL the engine compiles, and the
answer next to what a plausible text-to-SQL query returns on the same data
(for example 61 paid connections vs. 121, or $89 of Gateway revenue vs. $1,142).
Every row and number on that page is read live from the database; no model calls.

### Semi-additive metrics

Account counts are daily snapshots. `aggregation: snapshot` metrics are evaluated
on the last day of each period (or the end of the requested range) and never summed
across days; the compiled SQL and the answer both say so.

### Two definitions on purpose

`billable_production_accounts` (Finance: complete **or** relink_needed, the number
billed) and `healthy_production_accounts` (Product: complete only) are separate,
named metrics. The glossary maps "paid connections" to one and "working
connections" to the other.

## Tests that can fail

When one person writes both the data generator and the models, it's easy to write
tests that can never fail. Every test here guards a defect that is **really present
in its input**, and `make prove` demonstrates it by running the same check against
the unprotected input:

| Test | Guards against | Violations in unprotected input |
|---|---|---:|
| `unique` stg linked-account events | CDC re-delivery (same event_id twice) | 181 |
| `unique` stg Merge Link events | re-sent frontend beacons | 219 |
| `unique` stg Gateway requests | client retries logged twice (double-counted revenue) | 2,513 |
| `unique` stg Salesforce accounts | stale duplicate CRM records (dim fan-out) | 4 |
| `relationships` daily snapshot → `dim_integration` | slug spellings (`QuickBooksOnline`, `' WORKDAY '`, alias `successfactors`) | 350 |
| `relationships` Link sessions → `dim_integration` | same, in Merge Link beacons | 175 |
| `unique (linked_account_id, date_day)` daily snapshot | inclusive-bounds interval join on same-day status changes | 5,551 |
| `duration_seconds >= 0` sync runs | worker clock skew | 271 |
| `relationships` tool calls → `dim_customer` | internal sandbox traffic leaking into production | 2,700 |
| `relationships` Gateway requests → `dim_customer` | same | 1,913 |
| `account_difference = 0` billing reconciliation (warn) | billing system charging for test accounts | 2 (live warning) |

There are deliberately no `not_null`/`unique` tests on columns the generator or the
SQL already guarantees. The remaining checks compare independent artifacts:
documentation against data (above), and the metric engine against independently
written SQL (below).

## Evals

`evals/questions.yaml` has 26 questions from Finance, RevOps/GTM, Customer
Success, Product, Security and Engineering. Each has a `truth_sql` written directly
against the gold tables, independently of the metric registry.

- `make eval-engine` (no API key): 18 questions also specify the governed
  `query_metric` call that should answer them; the engine must reproduce `truth_sql`
  exactly. **18/18 pass.**
- `npm run eval:agent` (needs a key): asks the agent every question and grades its
  final `ANSWER:` line (numeric tolerance, name match, or `NOT_GOVERNED` for "What
  is our ARR?"). Three questions only work if the agent uses the glossary ("paid
  connections", "broken connections", "working connections").
  **26/26 correct** with Claude Sonnet 5.5 at medium effort. Every run calls
  `search_catalog` first. 23 answers come from governed metrics, ARR is
  declined, and the two with no metric (cross-sell count, enterprise customer
  count) use `run_sql` and are labeled ad-hoc.

### Planted stories

The generator plants five situations the agent should be able to find:

1. **Workday relink spike.** A simulated Workday auth change (Sep 15 to Oct 20, 2026) pushes the
   Workday relink-needed rate from ~0% to over 20%. Workday also has the worst
   credential success in Merge Link (~56% vs 80–96%), mostly `invalid_tenant_domain`.
2. **Enterprise churn drift.** Halcyon Payroll drops from 101 to 61 billable accounts
   after September, with sync failures and open issues rising first.
3. **BYOK revenue drop.** Quillstack moves Gateway traffic to bring-your-own-key on Oct 1:
   tokens rise ~35% while Gateway net revenue falls.
4. **Cross-sell.** Compliance-tool customers with heavy HRIS + ticketing usage and no
   Agent Handler.
5. **Over-billing.** The billing system invoiced Brightline Benefits for its test accounts
   in Sep and Oct (12 extra accounts), caught by the reconciliation test.

## Run it

Requirements: Python 3.11+, [uv](https://docs.astral.sh/uv/), Node 20+.

```bash
make setup          # Python venv + npm install
make all            # generate → dbt build → serving db + metadata checks → prove → eval-engine
```

The built `app/data/merge.duckdb` is committed, so the app also runs without the
Python steps.

```bash
cd app && cp .env.example .env.local   # add ANTHROPIC_API_KEY
npm run dev                            # http://localhost:3000
```

### Use it from Claude Code, Claude Desktop or Cursor (MCP)

```bash
claude mcp add merge-data -- npx tsx /absolute/path/to/app/mcp/server.ts
```

For Claude Desktop or Cursor, use command `npx` with args
`["tsx", "/absolute/path/to/app/mcp/server.ts"]`. The server exposes the same tools as
the web app (`search_catalog`, `list_metrics`, `describe_metric`, `describe_table`,
`query_metric`, `customer_360`, `data_freshness`, `run_sql`) plus the agent's
instructions. No API key is needed; the client's own model does the reasoning.

### Deploy (Vercel)

Import the repo with **Root Directory = `app`**. Set `ANTHROPIC_API_KEY` (and
optionally `RATE_LIMIT_PER_HOUR`, `DAILY_QUESTION_CAP`). Set a monthly spend limit
on the Anthropic workspace that owns the key: the in-app rate limit is per serverless
instance, so it's a courtesy, not the cost guard.

## Safety of ad-hoc SQL

`run_sql` is an escape hatch, labeled "not governed" in answers and in the UI. It
runs on a connection opened with `access_mode=READ_ONLY` and
`enable_external_access=false` (no file reads, no `ATTACH`, no extensions), against a
database that contains only gold and `meta_*` tables. Only a single
`SELECT`/`WITH` statement is accepted, and results are capped at 200 rows.

## Layout

```
generator/            synthetic sources, planted stories (S1–S5) and defects (D1–D8)
dbt/                  models/{staging,intermediate,marts}, seeds, generic tests
metadata/             metrics.yml (registry), glossary.yml
scripts/              build_serving.py (metadata layer + checks), check_tests_can_fail.py
evals/questions.yaml  26 questions with independent truth SQL
app/lib/              db.ts, catalog.ts, metrics.ts (compiler), tools.ts, agent.ts
app/mcp/server.ts     MCP server
app/app/              Next.js UI and API routes
docs/video-script.md  5-minute walkthrough
```

## Limitations

- Synthetic data; sync latency after the first sync isn't modeled.
- No orchestration or incremental models; the whole build runs in under a minute.
- Chat history sent to the model holds only questions and final answers, not earlier
  tool results.
