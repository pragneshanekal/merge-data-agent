import { query, type Row } from "./db";
import { runMetric, type MetricRequest } from "./metrics";

/**
 * Scripted walkthroughs for the "How it works" page. Every number and row
 * shown is read live from the serving database: the metadata rows the agent
 * reads at each step, the governed result, and a plausible naive query
 * (what text-to-SQL without the metadata layer might write) for contrast.
 * No model calls.
 */

export type Evidence =
  | { kind: "rows"; caption: string; rows: Row[] }
  | { kind: "sql"; caption: string; sql: string; params?: unknown[] };

export interface Step {
  title: string;
  tool: string | null;
  reads: string[]; // meta_* tables
  gold: string[]; // gold tables
  explain: string;
  evidence: Evidence[];
}

export interface Walkthrough {
  id: string;
  team: string;
  question: string;
  steps: Step[];
  governed: { answer: string; detail: string };
  naive: { answer: string; sql: string; why: string };
}

const fmtUsd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const fmtPct = (n: number) => `${(n * 100).toFixed(1)}%`;

async function one(sql: string, params: unknown[] = []): Promise<number> {
  const [r] = await query(sql, params);
  return Number(Object.values(r)[0]);
}

async function metric(req: MetricRequest) {
  const r = await runMetric(req);
  return { value: Number(r.rows[0]?.value), sql: r.sql, params: r.params, as_of: r.data_as_of, semantics: r.semantics };
}

async function paidConnections(): Promise<Walkthrough> {
  const req: MetricRequest = { metric: "billable_production_accounts", filters: [{ dimension: "customer", op: "=", value: "Halcyon Payroll" }] };
  const [gloss, met, dim, rel, tbl, tests, gov] = await Promise.all([
    query("select term, synonyms, maps_to_type, maps_to, guidance from meta_glossary where term = 'billable accounts'"),
    query("select metric_name, aggregation, model, time_column, expression, owner from meta_metrics where metric_name = 'billable_production_accounts'"),
    query("select dimension_name, join_table, column_name from meta_dimensions where dimension_name = 'customer'"),
    query("select from_table, from_column, to_table, to_column, cardinality, orphan_rows from meta_relationships where from_table = 'fct_linked_account_daily' and to_table = 'dim_customer'"),
    query("select table_name, grain, min_date, max_date from meta_tables where table_name = 'fct_linked_account_daily'"),
    query("select test_name, status, failures from meta_tests where table_name = 'fct_linked_account_daily'"),
    metric(req),
  ]);
  const naiveSql = `select count(distinct linked_account_id)
from fct_linked_account_daily f
join dim_customer c using (customer_id)
where c.customer_name = 'Halcyon Payroll'`;
  return {
    id: "paid",
    team: "Finance / Customer Success",
    question: "How many paid connections does Halcyon Payroll have right now?",
    steps: [
      {
        title: "Translate the business word",
        tool: "search_catalog",
        reads: ["meta_glossary"],
        gold: [],
        explain:
          "\"Paid connections\" isn't a column name anywhere. The glossary lists it as a synonym of billable accounts and points to one governed metric, with guidance on what it includes.",
        evidence: [{ kind: "rows", caption: "meta_glossary", rows: gloss }],
      },
      {
        title: "Read the metric's contract",
        tool: "describe_metric",
        reads: ["meta_metrics", "meta_dimensions"],
        gold: [],
        explain:
          "The metric says which model it lives on, its exact expression, and that it is a snapshot: count it on one day, never add days together. The customer dimension says a customer name lives on dim_customer.",
        evidence: [
          { kind: "rows", caption: "meta_metrics", rows: met },
          { kind: "rows", caption: "meta_dimensions", rows: dim },
        ],
      },
      {
        title: "Resolve the join and check trust",
        tool: "describe_table",
        reads: ["meta_relationships", "meta_tables", "meta_tests"],
        gold: [],
        explain: `The join to dim_customer is many-to-one with no orphans, so it can't inflate the count. "Right now" means the latest data date, ${String(tbl[0]?.max_date)}. The table's tests passed in the last build.`,
        evidence: [
          { kind: "rows", caption: "meta_relationships", rows: rel },
          { kind: "rows", caption: "meta_tables", rows: tbl },
          { kind: "rows", caption: "meta_tests", rows: tests },
        ],
      },
      {
        title: "Compile and run the governed SQL",
        tool: "query_metric",
        reads: [],
        gold: ["fct_linked_account_daily", "dim_customer"],
        explain: "The engine writes the SQL from the contract: the right model, the right join, one snapshot day, bound parameters. The agent never hand-writes it.",
        evidence: [{ kind: "sql", caption: `Result: ${gov.value}`, sql: gov.sql, params: gov.params }],
      },
    ],
    governed: { answer: `${gov.value} paid connections`, detail: `billable_production_accounts, snapshot on ${gov.as_of}` },
    naive: {
      answer: `${await one(naiveSql)} connections`,
      sql: naiveSql,
      why: "Counts every account that ever existed in the window: test accounts, incomplete connections and ones deleted months ago. It has no snapshot day.",
    },
  };
}

async function arr(): Promise<Walkthrough> {
  const [gloss, related] = await Promise.all([
    query("select term, synonyms, maps_to_type, maps_to, guidance from meta_glossary where term = 'arr'"),
    query("select metric_name, label, owner, aggregation from meta_metrics where unit = 'usd' order by metric_name"),
  ]);
  const naiveSql = `select sum(amount_usd) * 12
from fct_invoice_lines
where invoice_month = (select max(invoice_month) from fct_invoice_lines)`;
  return {
    id: "arr",
    team: "Finance",
    question: "What's our ARR?",
    steps: [
      {
        title: "Translate the business word",
        tool: "search_catalog",
        reads: ["meta_glossary"],
        gold: [],
        explain:
          "The glossary knows the term, and it deliberately maps to nothing: no one has signed off on an ARR definition. The guidance tells the agent not to invent one.",
        evidence: [{ kind: "rows", caption: "meta_glossary", rows: gloss }],
      },
      {
        title: "Offer what is governed",
        tool: "list_metrics",
        reads: ["meta_metrics"],
        gold: [],
        explain: "Instead of a number, the agent names the closest governed revenue metrics and who owns them.",
        evidence: [{ kind: "rows", caption: "meta_metrics (unit = usd)", rows: related }],
      },
    ],
    governed: { answer: "Declines: ARR has no governed definition", detail: "offers invoiced_revenue_usd instead" },
    naive: {
      answer: fmtUsd(await one(naiveSql)),
      sql: naiveSql,
      why: "Annualizes one month of invoices, including usage-based Agent Handler and Gateway lines and the over-billed test accounts. A confident number with a definition nobody agreed to.",
    },
  };
}

async function workdayRelink(): Promise<Walkthrough> {
  const req: MetricRequest = { metric: "relink_needed_rate", end_date: "2026-10-15", filters: [{ dimension: "integration", op: "=", value: "workday" }] };
  const [gloss, met, cols, dim, tests, gov] = await Promise.all([
    query("select term, maps_to_type, maps_to, guidance from meta_glossary where term = 'broken connection'"),
    query("select metric_name, aggregation, expression from meta_metrics where metric_name = 'relink_needed_rate'"),
    query("select column_name, description, allowed_values from meta_columns where table_name = 'fct_linked_account_daily' and column_name in ('status', 'is_test_account')"),
    query("select dimension_name, join_table, column_name from meta_dimensions where dimension_name = 'integration'"),
    query("select test_name, status, fails_when from meta_tests where table_name = 'fct_linked_account_daily' and test_name like 'relationships%'"),
    metric(req),
  ]);
  const naiveSql = `select count(*) filter (where status = 'relink_needed')::double / count(*)
from fct_linked_account_daily
where integration_slug = 'workday' and date_day = '2026-10-15'`;
  return {
    id: "relink",
    team: "Product",
    question: "What was the Workday broken-connection rate on October 15?",
    steps: [
      {
        title: "Translate the business word",
        tool: "search_catalog",
        reads: ["meta_glossary"],
        gold: [],
        explain: "\"Broken\" maps to the status value relink_needed, and the guidance points at the governed rate.",
        evidence: [{ kind: "rows", caption: "meta_glossary", rows: gloss }],
      },
      {
        title: "Read the definition and the column values",
        tool: "describe_metric",
        reads: ["meta_metrics", "meta_columns"],
        gold: [],
        explain:
          "The rate's denominator is billable accounts, which excludes test accounts and incomplete connections. The column metadata lists the allowed status values, so the agent can't filter on a value that doesn't exist.",
        evidence: [
          { kind: "rows", caption: "meta_metrics", rows: met },
          { kind: "rows", caption: "meta_columns", rows: cols },
        ],
      },
      {
        title: "Check the integration key is trustworthy",
        tool: "describe_table",
        reads: ["meta_dimensions", "meta_tests"],
        gold: [],
        explain:
          "Raw data spells Workday several ways. The relationship test proves every spelling was normalized to the slug 'workday', so one filter catches them all.",
        evidence: [
          { kind: "rows", caption: "meta_dimensions", rows: dim },
          { kind: "rows", caption: "meta_tests", rows: tests },
        ],
      },
      {
        title: "Compile and run the governed SQL",
        tool: "query_metric",
        reads: [],
        gold: ["fct_linked_account_daily"],
        explain: "Snapshot on the requested day, with the governed numerator and denominator.",
        evidence: [{ kind: "sql", caption: `Result: ${fmtPct(gov.value)}`, sql: gov.sql, params: gov.params }],
      },
    ],
    governed: { answer: fmtPct(gov.value), detail: `relink_needed_rate, snapshot on ${gov.as_of}` },
    naive: {
      answer: fmtPct(await one(naiveSql)),
      sql: naiveSql,
      why: "Divides by every row, including test accounts and connections that never finished setup, so the incident looks smaller than it was.",
    },
  };
}

async function gatewayRevenue(): Promise<Walkthrough> {
  const req: MetricRequest = { metric: "gateway_net_revenue_usd", start_date: "2026-10-01", end_date: "2026-10-31" };
  const [gloss, cols, tests, gov] = await Promise.all([
    query("select term, maps_to_type, maps_to, guidance from meta_glossary where term = 'gateway revenue'"),
    query("select column_name, description from meta_columns where table_name = 'fct_llm_requests' and column_name in ('billed_usd', 'merge_cogs_usd', 'net_revenue_usd', 'is_byok')"),
    query("select test_name, table_name, failures, fails_when from meta_tests where test_name like '%gateway%'"),
    metric(req),
  ]);
  const naiveSql = `select sum(billed_usd)
from fct_llm_requests
where request_date between '2026-10-01' and '2026-10-31'`;
  return {
    id: "gateway",
    team: "Finance",
    question: "How much Gateway revenue did we make in October?",
    steps: [
      {
        title: "Translate the business word",
        tool: "search_catalog",
        reads: ["meta_glossary"],
        gold: [],
        explain: "\"Gateway revenue\" maps to net revenue, Merge's take, not the amount billed.",
        evidence: [{ kind: "rows", caption: "meta_glossary", rows: gloss }],
      },
      {
        title: "Tell similar columns apart",
        tool: "describe_table",
        reads: ["meta_columns"],
        gold: [],
        explain:
          "Three dollar columns sit side by side. Their definitions say billed includes provider cost passed straight through, and only net revenue is Merge's.",
        evidence: [{ kind: "rows", caption: "meta_columns", rows: cols }],
      },
      {
        title: "Know duplicates are already handled",
        tool: "data_freshness",
        reads: ["meta_tests"],
        gold: [],
        explain: "Client retries log the same request twice. The uniqueness test shows those were removed before the gold table, so a plain sum is safe.",
        evidence: [{ kind: "rows", caption: "meta_tests", rows: tests }],
      },
      {
        title: "Compile and run the governed SQL",
        tool: "query_metric",
        reads: [],
        gold: ["fct_llm_requests"],
        explain: "A flow metric, so it's summed over the date range.",
        evidence: [{ kind: "sql", caption: `Result: ${fmtUsd(gov.value)}`, sql: gov.sql, params: gov.params }],
      },
    ],
    governed: { answer: fmtUsd(gov.value), detail: "gateway_net_revenue_usd, Oct 1–31" },
    naive: {
      answer: fmtUsd(await one(naiveSql)),
      sql: naiveSql,
      why: "Sums the billed amount, which is mostly the LLM providers' cost passed through. It overstates Merge's revenue more than tenfold.",
    },
  };
}

export interface LayerNode {
  name: string;
  rows: number;
  description: string;
}

export interface Overview {
  meta: LayerNode[];
  gold: LayerNode[];
  walkthroughs: Walkthrough[];
}

const META_DESCRIPTIONS: Record<string, string> = {
  meta_glossary: "Business words and synonyms → the metric, table or column they mean (or 'none').",
  meta_metrics: "Governed metric contracts: expression, model, flow vs snapshot, dimensions, owner.",
  meta_dimensions: "How each dimension resolves to a column, including joins.",
  meta_tables: "Each gold table's grain, primary key, time column, owner and date range.",
  meta_columns: "Every column's definition and its allowed values.",
  meta_relationships: "Joins with verified cardinality and orphan counts.",
  meta_tests: "dbt tests, their last result, and the defect each one guards against.",
  meta_data_quality: "Freshness and test results per table.",
};

let cached: Promise<Overview> | null = null;

export function overview(): Promise<Overview> {
  cached ??= (async () => {
    const counts = await query(
      Object.keys(META_DESCRIPTIONS)
        .map((t) => `select '${t}' as table_name, count(*) as n from ${t}`)
        .join(" union all "),
    );
    const gold = await query("select table_name, description, row_count from meta_tables order by table_name");
    const metaCounts = new Map(counts.map((r) => [String(r.table_name), Number(r.n)]));
    const meta = Object.entries(META_DESCRIPTIONS).map(([name, description]) => ({ name, description, rows: metaCounts.get(name) ?? 0 }));
    return {
      meta,
      gold: gold.map((g) => ({ name: String(g.table_name), description: String(g.description), rows: Number(g.row_count) })),
      walkthroughs: await Promise.all([paidConnections(), arr(), workdayRelink(), gatewayRevenue()]),
    };
  })();
  cached.catch(() => (cached = null));
  return cached;
}

const META_TABLES = new Set(Object.keys(META_DESCRIPTIONS));

export async function metaRows(table: string): Promise<Row[] | null> {
  if (!META_TABLES.has(table)) return null;
  return query(`select * from ${table} limit 40`);
}
