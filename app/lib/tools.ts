import { catalog } from "./catalog";
import { query, type Row } from "./db";
import { MetricError, runMetric, type MetricRequest } from "./metrics";

/**
 * Tool definitions shared by the MCP server and the web agent.
 * Each tool has a JSON schema (sent to the model) and a handler.
 */

export interface ToolDef {
  name: string;
  description: string;
  input_schema: { type: "object"; properties: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  handler: (input: Record<string, unknown>) => Promise<unknown>;
}

export class ToolInputError extends Error {}

const SQL_ROW_LIMIT = 200;
const FORBIDDEN_SQL = /\b(attach|detach|copy|export|import|install|load|pragma|set|call|create|insert|update|delete|drop|alter|vacuum|checkpoint)\b/i;

function words(s: string): string[] {
  return s.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1);
}

function score(queryWords: string[], text: string): number {
  const t = text.toLowerCase();
  return queryWords.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
}

async function searchCatalog(input: Record<string, unknown>) {
  const q = String(input.query ?? "").trim();
  if (!q) throw new ToolInputError("query is required");
  const cat = await catalog();
  const qw = words(q);
  const ql = q.toLowerCase();

  const glossary = cat.glossary
    .map((g) => {
      const names = [String(g.term), ...((g.synonyms as string[]) ?? [])];
      const exact = names.some((n) => ql.includes(n.toLowerCase()) || n.toLowerCase().includes(ql));
      return { g, s: (exact ? 10 : 0) + score(qw, names.join(" ")) * 2 + score(qw, String(g.guidance ?? "")) * 0.5 };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 5)
    .map(({ g }) => ({ term: g.term, synonyms: g.synonyms, maps_to_type: g.maps_to_type, maps_to: g.maps_to, guidance: g.guidance }));

  const metrics = [...cat.metrics.values()]
    .map((m) => ({ m, s: score(qw, `${m.metric_name.replace(/_/g, " ")} ${m.label}`) * 2 + score(qw, m.description) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 6)
    .map(({ m }) => ({ metric: m.metric_name, label: m.label, unit: m.unit, aggregation: m.aggregation, description: m.description }));

  const tables = cat.tables
    .map((t) => ({ t, s: score(qw, `${String(t.table_name).replace(/_/g, " ")} ${t.description}`) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 4)
    .map(({ t }) => ({ table: t.table_name, grain: t.grain, description: t.description }));

  const columns = cat.columns
    .map((c) => ({ c, s: score(qw, `${String(c.column_name).replace(/_/g, " ")} ${c.description}`) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 8)
    .map(({ c }) => ({ table: c.table_name, column: c.column_name, description: c.description, allowed_values: c.allowed_values }));

  return { query: q, glossary, metrics, tables, columns };
}

async function listMetrics() {
  const cat = await catalog();
  return [...cat.metrics.values()].map((m) => ({
    metric: m.metric_name,
    label: m.label,
    unit: m.unit,
    aggregation: m.aggregation,
    owner: m.owner,
    dimensions: m.dimensions,
  }));
}

async function describeMetric(input: Record<string, unknown>) {
  const cat = await catalog();
  const m = cat.metrics.get(String(input.metric));
  if (!m) throw new ToolInputError(`Unknown metric '${input.metric}'. Call list_metrics.`);
  return {
    ...m,
    data_as_of: cat.maxDate.get(m.model),
    dimensions: m.dimensions.map((d) => {
      const dim = cat.dimensions.get(d)!;
      return { name: d, description: dim.description, column: dim.join_table ? `${dim.join_table}.${dim.column_name}` : `${m.model}.${dim.column_name}` };
    }),
  };
}

async function describeTable(input: Record<string, unknown>) {
  const name = String(input.table);
  const [t] = await query("select * from meta_tables where table_name = $1", [name]);
  if (!t) throw new ToolInputError(`Unknown table '${name}'. Gold tables: ${(await catalog()).tables.map((x) => x.table_name).join(", ")}`);
  const [columns, joins, tests] = await Promise.all([
    query("select column_name, data_type, description, allowed_values, is_primary_key, example_values from meta_columns where table_name = $1 order by ordinal", [name]),
    query("select * from meta_relationships where from_table = $1 or to_table = $1", [name]),
    query("select test_name, column_name, status, failures, fails_when from meta_tests where table_name = $1", [name]),
  ]);
  return { ...t, columns, joins, tests };
}

async function queryMetric(input: Record<string, unknown>) {
  try {
    return await runMetric(input as unknown as MetricRequest);
  } catch (e) {
    if (e instanceof MetricError) throw new ToolInputError(e.message);
    throw e;
  }
}

async function customer360(input: Record<string, unknown>) {
  const needle = String(input.customer ?? "").trim();
  if (!needle) throw new ToolInputError("customer is required");
  const matches = await query(
    "select * from dim_customer where customer_id = $1 or customer_name ilike $2 order by customer_name limit 6",
    [needle, `%${needle}%`],
  );
  if (matches.length === 0) throw new ToolInputError(`No customer matches '${needle}'.`);
  if (matches.length > 1 && !matches.some((m) => String(m.customer_name).toLowerCase() === needle.toLowerCase())) {
    return { ambiguous: true, candidates: matches.map((m) => ({ customer_id: m.customer_id, customer_name: m.customer_name })) };
  }
  const c = matches.find((m) => String(m.customer_name).toLowerCase() === needle.toLowerCase()) ?? matches[0];
  const id = String(c.customer_id);
  const [health, byIntegration, invoices, agentHandler, gateway, reconciliation] = await Promise.all([
    query(
      `select date_day, billable_accounts, healthy_accounts, relink_needed_accounts,
              round(relink_needed_share, 4) as relink_needed_share,
              round(sync_failure_rate_7d, 4) as sync_failure_rate_7d, open_issues
       from customer_health_daily
       where customer_id = $1 and (date_day = last_day(date_day) or date_day = (select max(date_day) from customer_health_daily))
       order by date_day`,
      [id],
    ),
    query(
      `select integration_slug, count(*) filter (where is_billable) as billable,
              count(*) filter (where status = 'relink_needed' and not is_test_account) as relink_needed,
              count(*) filter (where is_test_account) as test_accounts
       from fct_linked_account_daily
       where customer_id = $1 and date_day = (select max(date_day) from fct_linked_account_daily)
       group by 1 order by billable desc`,
      [id],
    ),
    query(
      `select invoice_month, product, plan, quantity, amount_usd from fct_invoice_lines
       where customer_id = $1 order by invoice_month desc, product limit 18`,
      [id],
    ),
    query(
      `select count(*) as tool_calls_30d, round(avg((status = 'ok')::int), 4) as success_rate,
              round(avg((status = 'blocked_dlp')::int), 4) as dlp_block_rate, sum(credits) as credits
       from fct_tool_calls where customer_id = $1
         and call_date > (select max(call_date) from fct_tool_calls) - interval 30 day`,
      [id],
    ),
    query(
      `select count(*) as requests_30d, sum(total_tokens) as tokens, round(sum(net_revenue_usd), 2) as net_revenue_usd,
              round(avg(is_byok::int), 4) as byok_share, round(avg(is_failover::int), 4) as failover_rate
       from fct_llm_requests where customer_id = $1
         and request_date > (select max(request_date) from fct_llm_requests) - interval 30 day`,
      [id],
    ),
    query(
      `select invoice_month, invoiced_accounts, modeled_billable_accounts, account_difference
       from fct_billing_reconciliation where customer_id = $1 and account_difference <> 0 order by invoice_month`,
      [id],
    ),
  ]);
  return {
    customer: c,
    health_month_end_and_latest: health,
    linked_accounts_by_integration_latest: byIntegration,
    invoices: invoices,
    agent_handler_last_30d: c.uses_agent_handler ? agentHandler[0] : "not an Agent Handler customer",
    gateway_last_30d: c.uses_gateway ? gateway[0] : "not a Gateway customer",
    billing_discrepancies: reconciliation,
    sources: ["dim_customer", "customer_health_daily", "fct_linked_account_daily", "fct_invoice_lines", "fct_tool_calls", "fct_llm_requests", "fct_billing_reconciliation"],
  };
}

async function dataFreshness() {
  return query(
    `select table_name, latest_data_date, tests_total, tests_passed, tests_warned, tests_failed, built_at
     from meta_data_quality order by table_name`,
  );
}

async function runSql(input: Record<string, unknown>) {
  const sql = String(input.sql ?? "").trim().replace(/;+\s*$/, "");
  if (!/^(select|with)\b/i.test(sql)) throw new ToolInputError("Only a single SELECT (or WITH ... SELECT) statement is allowed.");
  if (sql.includes(";")) throw new ToolInputError("Only one statement is allowed.");
  if (FORBIDDEN_SQL.test(sql.replace(/'[^']*'/g, "''"))) throw new ToolInputError("Statement uses a keyword that is not allowed in read-only analysis.");
  let rows: Row[];
  try {
    rows = await query(`select * from (${sql}) as q limit ${SQL_ROW_LIMIT + 1}`);
  } catch (e) {
    throw new ToolInputError(`SQL error: ${(e as Error).message}`);
  }
  return {
    governed: false,
    note: "Ad-hoc SQL over gold tables, not a governed metric. Say so in the answer.",
    sql,
    rows: rows.slice(0, SQL_ROW_LIMIT),
    truncated: rows.length > SQL_ROW_LIMIT,
  };
}

const FILTER_SCHEMA = {
  type: "object",
  properties: {
    dimension: { type: "string" },
    op: { type: "string", enum: ["=", "!=", "in", "not_in", ">", ">=", "<", "<=", "contains"] },
    value: {
      anyOf: [
        { type: "string" },
        { type: "number" },
        { type: "boolean" },
        { type: "array", items: { anyOf: [{ type: "string" }, { type: "number" }, { type: "boolean" }] } },
      ],
    },
  },
  required: ["dimension", "op", "value"],
  additionalProperties: false,
};

export const TOOLS: ToolDef[] = [
  {
    name: "search_catalog",
    description:
      "Look up business terms in the metadata layer: glossary terms and synonyms, governed metrics, gold tables and columns. Call this first for any business word in a question (e.g. 'paid connections', 'broken integrations', 'ARR', 'at-risk').",
    input_schema: { type: "object", properties: { query: { type: "string", description: "Business term or short phrase." } }, required: ["query"], additionalProperties: false },
    handler: searchCatalog,
  },
  {
    name: "list_metrics",
    description: "List every governed metric with its unit, aggregation type (flow or snapshot), owner and allowed dimensions.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    handler: listMetrics,
  },
  {
    name: "describe_metric",
    description: "Full definition of one governed metric: description, source model, SQL expression, allowed dimensions, data as-of date.",
    input_schema: { type: "object", properties: { metric: { type: "string" } }, required: ["metric"], additionalProperties: false },
    handler: describeMetric,
  },
  {
    name: "describe_table",
    description: "Describe a gold table: grain, primary key, time column, every column with its definition and allowed values, joins, and data-quality tests.",
    input_schema: { type: "object", properties: { table: { type: "string" } }, required: ["table"], additionalProperties: false },
    handler: describeTable,
  },
  {
    name: "query_metric",
    description:
      "Compute a governed metric. Optionally break it down by dimensions, filter it, restrict dates (YYYY-MM-DD, inclusive) and bucket by day/week/month. " +
      "Snapshot metrics (account counts) are evaluated on the last day of each period, never summed across days. Returns rows plus the SQL that produced them.",
    input_schema: {
      type: "object",
      properties: {
        metric: { type: "string" },
        group_by: { type: "array", items: { type: "string" }, description: "Dimension names allowed for the metric." },
        filters: { type: "array", items: FILTER_SCHEMA },
        start_date: { type: "string", description: "YYYY-MM-DD" },
        end_date: { type: "string", description: "YYYY-MM-DD" },
        grain: { type: "string", enum: ["none", "day", "week", "month"] },
        order: { type: "string", enum: ["value_desc", "value_asc", "period"] },
        limit: { type: "integer", minimum: 1, maximum: 500 },
      },
      required: ["metric"],
      additionalProperties: false,
    },
    handler: queryMetric,
  },
  {
    name: "customer_360",
    description:
      "Account review for one Merge customer (by name or customer_id): profile and owner, month-end connection health, linked accounts by integration, invoices, Agent Handler and Gateway usage (last 30 days), and billing discrepancies.",
    input_schema: { type: "object", properties: { customer: { type: "string" } }, required: ["customer"], additionalProperties: false },
    handler: customer360,
  },
  {
    name: "data_freshness",
    description: "Latest data date, last build time and dbt test results for every gold table.",
    input_schema: { type: "object", properties: {}, additionalProperties: false },
    handler: dataFreshness,
  },
  {
    name: "run_sql",
    description:
      "Escape hatch: one read-only SELECT over the gold tables and meta_* tables (meta_tables, meta_columns, meta_relationships, meta_metrics, meta_glossary, meta_tests, meta_data_quality). " +
      "Use only when no governed metric fits; the answer must then say it is not a governed metric. Max 200 rows.",
    input_schema: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"], additionalProperties: false },
    handler: runSql,
  },
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export async function callTool(name: string, input: Record<string, unknown>): Promise<{ ok: boolean; result: unknown }> {
  const tool = TOOLS_BY_NAME.get(name);
  if (!tool) return { ok: false, result: { error: `Unknown tool ${name}` } };
  try {
    return { ok: true, result: await tool.handler(input ?? {}) };
  } catch (e) {
    if (e instanceof ToolInputError) return { ok: false, result: { error: e.message } };
    return { ok: false, result: { error: `Internal error: ${(e as Error).message}` } };
  }
}
