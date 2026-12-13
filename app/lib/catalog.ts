import { query, type Row } from "./db";

/** The metadata layer, read from the meta_* tables in the serving database. */

export interface Metric {
  metric_name: string;
  label: string;
  description: string;
  owner: string;
  unit: string;
  model: string;
  time_column: string;
  aggregation: "flow" | "snapshot";
  expression: string;
  dimensions: string[];
}

export interface Dimension {
  dimension_name: string;
  join_table: string | null;
  column_name: string;
  description: string;
}

export interface Relationship {
  from_table: string;
  from_column: string;
  to_table: string;
  to_column: string;
  cardinality: string;
  orphan_rows: number;
  enforced_by_test: boolean;
}

export interface Catalog {
  metrics: Map<string, Metric>;
  dimensions: Map<string, Dimension>;
  relationships: Relationship[];
  tables: Row[];
  columns: Row[];
  glossary: Row[];
  maxDate: Map<string, string>; // table -> latest date in its time column
  identifiers: Set<string>; // every table and column name, for validating SQL fragments
}

let cached: Promise<Catalog> | null = null;

export function catalog(): Promise<Catalog> {
  if (!cached) cached = load();
  return cached;
}

async function load(): Promise<Catalog> {
  const [metrics, dims, rels, tables, columns, glossary] = await Promise.all([
    query("select * from meta_metrics order by metric_name"),
    query("select * from meta_dimensions order by dimension_name"),
    query("select * from meta_relationships"),
    query("select * from meta_tables order by table_name"),
    query("select * from meta_columns order by table_name, ordinal"),
    query("select * from meta_glossary order by term"),
  ]);
  const identifiers = new Set<string>();
  for (const t of tables) identifiers.add(String(t.table_name));
  for (const c of columns) identifiers.add(String(c.column_name));
  return {
    metrics: new Map(metrics.map((m) => [String(m.metric_name), m as unknown as Metric])),
    dimensions: new Map(dims.map((d) => [String(d.dimension_name), d as unknown as Dimension])),
    relationships: rels as unknown as Relationship[],
    tables,
    columns,
    glossary,
    maxDate: new Map(tables.filter((t) => t.max_date).map((t) => [String(t.table_name), String(t.max_date)])),
    identifiers,
  };
}
