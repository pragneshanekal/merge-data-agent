import type { NextConfig } from "next";

const config: NextConfig = {
  // DuckDB is a native module: load it from node_modules at runtime instead of bundling it.
  serverExternalPackages: ["@duckdb/node-api", "@duckdb/node-bindings"],
  // Ship the read-only serving database with the API routes.
  outputFileTracingIncludes: {
    "/api/chat": ["./data/merge.duckdb"],
    "/api/catalog": ["./data/merge.duckdb"],
  },
};

export default config;
