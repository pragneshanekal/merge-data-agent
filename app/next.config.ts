import type { NextConfig } from "next";

const config: NextConfig = {
  // DuckDB is a native module: load it from node_modules at runtime instead of bundling it.
  serverExternalPackages: ["@duckdb/node-api", "@duckdb/node-bindings"],
  // Ship the read-only serving database with the API routes, plus DuckDB's Linux
  // shared library: the .node binding loads libduckdb.so at runtime, which file
  // tracing doesn't see.
  outputFileTracingIncludes: {
    "/api/chat": ["./data/merge.duckdb", "./node_modules/@duckdb/node-bindings-linux-x64/**"],
    "/api/catalog": ["./data/merge.duckdb", "./node_modules/@duckdb/node-bindings-linux-x64/**"],
    "/api/walkthrough": ["./data/merge.duckdb", "./node_modules/@duckdb/node-bindings-linux-x64/**"],
    "/api/metadata": ["./data/merge.duckdb", "./node_modules/@duckdb/node-bindings-linux-x64/**"],
  },
};

export default config;
