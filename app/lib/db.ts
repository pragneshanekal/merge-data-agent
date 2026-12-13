import os from "node:os";
import path from "node:path";
import { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";

/**
 * One read-only connection to the serving database (gold tables + meta_* tables).
 * enable_external_access=false blocks read_csv/read_parquet/ATTACH/INSTALL, so even
 * ad-hoc SQL can only see what the serving database contains.
 */
const DB_PATH = process.env.MERGE_DB_PATH ?? path.join(process.cwd(), "data", "merge.duckdb");

let connPromise: Promise<DuckDBConnection> | null = null;

function connection(): Promise<DuckDBConnection> {
  if (!connPromise) {
    connPromise = (async () => {
      const instance = await DuckDBInstance.create(DB_PATH, {
        access_mode: "READ_ONLY",
        threads: "2",
        // serverless hosts only allow writes under /tmp; path settings must come
        // before enable_external_access, which locks them
        home_directory: os.tmpdir(),
        temp_directory: path.join(os.tmpdir(), "duckdb"),
        enable_external_access: "false",
      });
      return instance.connect();
    })();
  }
  return connPromise;
}

export type Row = Record<string, unknown>;

/** Convert DuckDB JS values (bigint, DATE/TIMESTAMP objects, lists) to plain JSON values. */
function plain(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return Number(v);
  if (Array.isArray(v)) return v.map(plain);
  if (v instanceof Date) {
    const iso = v.toISOString(); // DuckDB DATE/TIMESTAMP arrive as UTC Dates
    return iso.endsWith("T00:00:00.000Z") ? iso.slice(0, 10) : iso.slice(0, 19).replace("T", " ");
  }
  if (typeof v === "object") {
    const items = (v as { items?: unknown[] }).items;
    if (Array.isArray(items)) return items.map(plain); // DuckDBListValue
    return String(v); // DATE, TIMESTAMP, DECIMAL value classes
  }
  return v;
}

export async function query(sql: string, params: unknown[] = []): Promise<Row[]> {
  const conn = await connection();
  const reader = await conn.runAndReadAll(sql, params as never);
  return reader.getRowObjectsJS().map((r) => {
    const out: Row = {};
    for (const [k, v] of Object.entries(r)) out[k] = plain(v);
    return out;
  });
}
