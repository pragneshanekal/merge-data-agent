import { catalog, type Metric } from "./catalog";
import { query, type Row } from "./db";

/**
 * Compiles a governed metric request into SQL.
 *
 * Only names that exist in the metadata layer are interpolated into SQL (metric
 * expressions, models, columns, joins). User-supplied filter values and dates are
 * always bound parameters.
 */

export type Grain = "none" | "day" | "week" | "month";
export type FilterOp = "=" | "!=" | "in" | "not_in" | ">" | ">=" | "<" | "<=" | "contains";

export interface Filter {
  dimension: string;
  op: FilterOp;
  value: string | number | boolean | Array<string | number | boolean>;
}

export interface MetricRequest {
  metric: string;
  group_by?: string[];
  filters?: Filter[];
  start_date?: string;
  end_date?: string;
  grain?: Grain;
  order?: "value_desc" | "value_asc" | "period";
  limit?: number;
}

export interface MetricResult {
  metric: string;
  label: string;
  unit: string;
  aggregation: string;
  definition: string;
  owner: string;
  period: { start: string; end: string; grain: Grain };
  data_as_of: string;
  semantics: string;
  sql: string;
  params: unknown[];
  rows: Row[];
  row_count: number;
  truncated: boolean;
}

export class MetricError extends Error {}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GRAIN_INTERVAL: Record<Exclude<Grain, "none">, string> = { day: "1 day", week: "1 week", month: "1 month" };

function qi(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export async function compileMetric(req: MetricRequest): Promise<{ sql: string; params: unknown[]; metric: Metric; start: string; end: string; grain: Grain; asOf: string }> {
  const cat = await catalog();
  const metric = cat.metrics.get(req.metric);
  if (!metric) {
    throw new MetricError(`Unknown metric '${req.metric}'. Call list_metrics or search_catalog to find the right one.`);
  }
  const groupBy = req.group_by ?? [];
  const filters = req.filters ?? [];
  const grain: Grain = req.grain ?? "none";
  for (const d of [...groupBy, ...filters.map((f) => f.dimension)]) {
    if (!metric.dimensions.includes(d)) {
      throw new MetricError(`Metric '${metric.metric_name}' cannot be broken down or filtered by '${d}'. Allowed: ${metric.dimensions.join(", ")}.`);
    }
  }
  for (const d of [req.start_date, req.end_date]) {
    if (d !== undefined && !DATE_RE.test(d)) throw new MetricError(`Dates must be YYYY-MM-DD, got '${d}'.`);
  }

  const asOf = cat.maxDate.get(metric.model);
  if (!asOf) throw new MetricError(`No data dates recorded for ${metric.model}.`);
  const end = req.end_date && req.end_date < asOf ? req.end_date : asOf;
  const start = req.start_date ?? (metric.aggregation === "snapshot" && grain === "none" ? end : "2000-01-01");

  const params: unknown[] = [];
  const p = (v: unknown) => {
    params.push(v);
    return `$${params.length}`;
  };

  // joins needed by the requested dimensions, resolved through meta_relationships
  const joins = new Map<string, string>();
  const dimExpr = (name: string): string => {
    const dim = cat.dimensions.get(name)!;
    if (!dim.join_table) return `f.${qi(dim.column_name)}`;
    const rel = cat.relationships.find((r) => r.from_table === metric.model && r.to_table === dim.join_table);
    if (!rel) throw new MetricError(`No declared join from ${metric.model} to ${dim.join_table}.`);
    const alias = `j_${dim.join_table}`;
    joins.set(alias, `left join ${qi(dim.join_table)} ${alias} on ${alias}.${qi(rel.to_column)} = f.${qi(rel.from_column)}`);
    return `${alias}.${qi(dim.column_name)}`;
  };

  const tc = `f.${qi(metric.time_column)}`;
  const where: string[] = [`${tc} between ${p(start)}::date and ${p(end)}::date`];
  if (metric.aggregation === "snapshot") {
    // semi-additive: evaluate on the last day of each period (capped at the end of the range)
    where.push(
      grain === "none"
        ? `${tc} = ${p(end)}::date`
        : `${tc} = least(date_trunc('${grain}', ${tc}) + interval ${GRAIN_INTERVAL[grain]} - interval 1 day, ${p(end)}::date)::date`,
    );
  }
  for (const f of filters) {
    const col = dimExpr(f.dimension);
    const vals = Array.isArray(f.value) ? f.value : [f.value];
    switch (f.op) {
      case "in":
      case "not_in":
        where.push(`${col}::varchar ${f.op === "in" ? "in" : "not in"} (${vals.map((v) => p(String(v))).join(", ")})`);
        break;
      case "contains":
        where.push(`${col}::varchar ilike ${p(`%${vals[0]}%`)}`);
        break;
      case "=":
      case "!=":
        if (typeof vals[0] === "string") where.push(`lower(${col}::varchar) ${f.op} lower(${p(vals[0])})`);
        else where.push(`${col} ${f.op} ${p(vals[0])}`);
        break;
      default:
        where.push(`${col} ${f.op} ${p(vals[0])}`);
    }
  }

  const baseCols = [`f.*`];
  if (grain !== "none") baseCols.push(`date_trunc('${grain}', ${tc})::date as __period`);
  groupBy.forEach((d) => baseCols.push(`${dimExpr(d)} as ${qi(`__dim_${d}`)}`));

  const outCols: string[] = [];
  if (grain !== "none") outCols.push(`__period as period`);
  groupBy.forEach((d) => outCols.push(`${qi(`__dim_${d}`)} as ${qi(d)}`));
  outCols.push(`${metric.expression} as value`);

  const order =
    req.order === "period" || (grain !== "none" && !req.order)
      ? `order by ${grain !== "none" ? "period" : "value desc"}${groupBy.length ? ", value desc" : ""}`
      : req.order === "value_asc"
        ? "order by value asc nulls last"
        : "order by value desc nulls last";
  const limit = Math.min(Math.max(req.limit ?? 100, 1), 500);

  const sql = [
    `with base as (`,
    `  select ${baseCols.join(", ")}`,
    `  from ${qi(metric.model)} f`,
    ...[...joins.values()].map((j) => `  ${j}`),
    `  where ${where.join("\n    and ")}`,
    `)`,
    `select ${outCols.join(", ")}`,
    `from base`,
    outCols.length > 1 ? `group by all` : ``,
    order,
    `limit ${limit + 1}`,
  ]
    .filter(Boolean)
    .join("\n");

  return { sql, params, metric, start, end, grain, asOf };
}

export async function runMetric(req: MetricRequest): Promise<MetricResult> {
  const { sql, params, metric, start, end, grain, asOf } = await compileMetric(req);
  const limit = Math.min(Math.max(req.limit ?? 100, 1), 500);
  const rows = await query(sql, params);
  const truncated = rows.length > limit;
  const semantics =
    metric.aggregation === "snapshot"
      ? grain === "none"
        ? `Snapshot on ${end} (semi-additive; not summed over days).`
        : `Snapshot on the last day of each ${grain} (capped at ${end}); not summed over days.`
      : `Aggregated over every row from ${start === "2000-01-01" ? "the start of the data" : start} to ${end}.`;
  return {
    metric: metric.metric_name,
    label: metric.label,
    unit: metric.unit,
    aggregation: metric.aggregation,
    definition: metric.description,
    owner: metric.owner,
    period: { start, end, grain },
    data_as_of: asOf,
    semantics,
    sql,
    params,
    rows: truncated ? rows.slice(0, limit) : rows,
    row_count: Math.min(rows.length, limit),
    truncated,
  };
}
