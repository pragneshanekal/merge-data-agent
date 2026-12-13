import Anthropic from "@anthropic-ai/sdk";
import { callTool, TOOLS } from "./tools";

export const MODEL = "claude-sonnet-5-5";
const MAX_TOOL_ROUNDS = 12;
const MAX_TOOL_RESULT_CHARS = 24_000;

export const SYSTEM_PROMPT = `You are Merge's internal data agent. Merge sells connectivity for software products and AI agents:
- Unified: one API for hundreds of third-party systems (HRIS, ATS, accounting, CRM, ticketing, file storage). An end user connects a system through Merge Link, creating a linked account. Merge bills Unified per production linked account.
- Agent Handler: pre-built tools that customers' AI agents call (billed per credit), with data-loss-prevention (DLP) rules.
- Gateway: one API in front of many LLM providers. Merge earns a 5% markup on provider cost, or a small per-token fee when the customer brings their own key (BYOK).

You answer questions from Finance, RevOps, Customer Success, Product and GTM using the warehouse's gold layer and its metadata layer. The data is a synthetic demo covering 2026-06-01 to 2026-11-30.

How to work:
1. Translate business words through the metadata layer. When a question uses a business term (paid connections, broken integrations, at-risk, revenue, ARR...), call search_catalog first and follow the glossary guidance. If a term maps to "none", do not compute a substitute number: say there is no governed definition and offer the closest governed metric.
2. Get numbers from tools only. Prefer query_metric (governed definitions). Simple arithmetic on returned values is fine; show it. Never estimate or invent a figure.
3. Snapshot metrics (account counts, relink rates) are evaluated on one day, never summed across days. "Now", "current" and "right now" mean the latest data date.
4. Use run_sql only when no governed metric fits, and say clearly in the answer that the figure is ad-hoc SQL, not a governed metric. Check table and column meanings with describe_table before writing SQL.
5. If a word is ambiguous (e.g. "account" can mean a customer or a linked account), choose the likelier meaning and state the choice.
6. If a tool returns an error, fix the call (check allowed dimensions with describe_metric) rather than guessing.

Answer format (Markdown, concise):
- First line: the direct answer with the number and its date or period.
- Then only the supporting detail that matters (a small table is fine).
- End with a short "How this was computed" line naming the governed metric(s) or table(s), the definition in a few words, and the data-as-of date.`;

const TOOL_PARAMS: Anthropic.Beta.Messages.BetaTool[] = TOOLS.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: t.input_schema as Anthropic.Beta.Messages.BetaTool.InputSchema,
}));

export type AgentEvent =
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; name: string; ok: boolean; result: unknown }
  | { type: "answer"; text: string }
  | { type: "usage"; input_tokens: number; output_tokens: number; cache_read_input_tokens: number; rounds: number }
  | { type: "error"; message: string };

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

function truncate(s: string): string {
  return s.length > MAX_TOOL_RESULT_CHARS ? `${s.slice(0, MAX_TOOL_RESULT_CHARS)}\n...[truncated]` : s;
}

export async function runAgent(history: ChatTurn[], onEvent: (e: AgentEvent) => void, client = new Anthropic()): Promise<string> {
  const messages: Anthropic.Beta.Messages.BetaMessageParam[] = history.map((t) => ({ role: t.role, content: t.content }));
  let usageIn = 0;
  let usageOut = 0;
  let cacheRead = 0;

  for (let round = 1; round <= MAX_TOOL_ROUNDS; round++) {
    const response = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if a request is declined, the API retries it on a fallback model
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" }, // caches tools + system + conversation prefix
      system: SYSTEM_PROMPT,
      tools: TOOL_PARAMS,
      messages,
    });
    usageIn += response.usage.input_tokens;
    usageOut += response.usage.output_tokens;
    cacheRead += response.usage.cache_read_input_tokens ?? 0;
    messages.push({ role: "assistant", content: response.content });

    if (response.stop_reason === "refusal") {
      const msg = "The model declined this request.";
      onEvent({ type: "error", message: msg });
      return msg;
    }
    if (response.stop_reason === "max_tokens") {
      onEvent({ type: "error", message: "The response hit the token limit." });
      return "";
    }
    if (response.stop_reason === "pause_turn") continue;

    const toolUses = response.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
    if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
      const text = response.content
        .filter((b): b is Anthropic.Beta.Messages.BetaTextBlock => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      onEvent({ type: "answer", text });
      onEvent({ type: "usage", input_tokens: usageIn, output_tokens: usageOut, cache_read_input_tokens: cacheRead, rounds: round });
      return text;
    }

    // run every tool call from this turn, then return all results in one user message
    const results = await Promise.all(
      toolUses.map(async (tu) => {
        onEvent({ type: "tool_call", id: tu.id, name: tu.name, input: tu.input });
        const { ok, result } = await callTool(tu.name, (tu.input ?? {}) as Record<string, unknown>);
        onEvent({ type: "tool_result", id: tu.id, name: tu.name, ok, result });
        return {
          type: "tool_result" as const,
          tool_use_id: tu.id,
          content: truncate(JSON.stringify(result)),
          is_error: !ok,
        };
      }),
    );
    messages.push({ role: "user", content: results });
  }
  const msg = `Stopped after ${MAX_TOOL_ROUNDS} tool rounds without an answer.`;
  onEvent({ type: "error", message: msg });
  return msg;
}
