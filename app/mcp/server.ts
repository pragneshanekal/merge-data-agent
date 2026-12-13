/**
 * MCP server (stdio) exposing the same governed tools the web agent uses.
 *
 *   npm run mcp                       # from app/
 *
 * Claude Code:  claude mcp add merge-data -- npx tsx /abs/path/app/mcp/server.ts
 * Claude Desktop / Cursor: command "npx", args ["tsx", "/abs/path/app/mcp/server.ts"]
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

// Resolve the database relative to this file so the server works from any cwd.
const here = path.dirname(fileURLToPath(import.meta.url));
process.env.MERGE_DB_PATH ??= path.join(here, "..", "data", "merge.duckdb");

const { TOOLS, callTool } = await import("../lib/tools");
const { SYSTEM_PROMPT } = await import("../lib/agent");

const server = new Server(
  { name: "merge-data-agent", version: "1.0.0" },
  { capabilities: { tools: {} }, instructions: SYSTEM_PROMPT },
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const { ok, result } = await callTool(req.params.name, (req.params.arguments ?? {}) as Record<string, unknown>);
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: !ok };
});

await server.connect(new StdioServerTransport());
