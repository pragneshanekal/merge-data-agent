# Walkthrough video script (~5 minutes)

Record the browser and a terminal side by side. Rough timings in brackets.

## 1. The problem (0:00–0:40)

"Analysts at a company like this spend their week answering the same questions:
how many accounts are we billing, which integrations are breaking, which customers
are at risk. An AI agent could answer them, but only if it knows what the words
mean. 'Billable accounts' can be counted three ways, and an account count is a
snapshot, so summing it across days is wrong. So I built the context layer first,
and the agent second."

## 2. The data and its defects (0:40–1:30)

- Terminal: `make all`. Point at the raw row counts, then the dbt summary
  (`PASS=37 WARN=1`).
- "The sources are messy on purpose: CDC re-deliveries, slug spellings, clock skew,
  duplicate CRM records, sandbox traffic." Show `make prove`: "Every test guards a
  defect that is really there. Here's the count each test would catch if its
  transform were removed. No tests that can't fail."
- "The one warning is real: billing charged Brightline Benefits for test accounts."

## 3. The metadata layer (1:30–2:20)

- Open `app/data/merge.duckdb` (DuckDB CLI or the MCP `describe_table` tool):
  `select * from meta_glossary`, `select * from meta_metrics where metric_name like '%accounts%'`.
- "Every definition is written once next to the model and compiled into tables
  the agent can join to. The build fails if the docs and the data disagree. It
  caught three undocumented columns while I was building this."

## 4. The agent (2:20–4:10)

In the web app:

1. "Did any customer get invoiced for more Unified accounts than we can account for?"
   Open the steps: glossary lookup → `billing_account_discrepancy` → `customer_360`.
2. "Gateway tokens went up in October but revenue didn't. Why?"
   It should find Quillstack's move to BYOK and explain the pricing difference.
3. "What's our ARR?" It declines, because ARR maps to `none` in the glossary, and
   offers invoiced revenue instead. "That refusal is a feature."
4. "Which HRIS integrations struggle most in Merge Link, and why?" Workday,
   `invalid_tenant_domain`. Open the SQL to show the compiled metric with bound parameters.

## 5. Proof and reuse (4:10–5:00)

- Terminal: `npm run eval:engine` → 18/18, then `npm run eval:agent` → 26/26.
- Claude Code with the MCP server: ask "how many paid connections does Halcyon
  Payroll have?" "Same tools, any client."
- Close: "The interesting work isn't the chat box. It's the gold layer, the
  definitions, and the tests that make the answers trustworthy."
