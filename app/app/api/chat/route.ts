import Anthropic from "@anthropic-ai/sdk";
import { runAgent, type AgentEvent, type ChatTurn } from "@/lib/agent";

export const runtime = "nodejs";
export const maxDuration = 120;

// Simple per-instance limits. The hard cost guard is the spend limit on the Anthropic workspace.
const PER_IP_PER_HOUR = Number(process.env.RATE_LIMIT_PER_HOUR ?? 15);
const DAILY_CAP = Number(process.env.DAILY_QUESTION_CAP ?? 300);
const hits = new Map<string, number[]>();
let day = new Date().toISOString().slice(0, 10);
let dayCount = 0;

function limited(ip: string): string | null {
  const today = new Date().toISOString().slice(0, 10);
  if (today !== day) {
    day = today;
    dayCount = 0;
  }
  if (dayCount >= DAILY_CAP) return "The demo has reached its daily question limit. Please try again tomorrow.";
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3_600_000);
  if (recent.length >= PER_IP_PER_HOUR) return "You've asked a lot of questions in the last hour. Please wait a bit.";
  recent.push(now);
  hits.set(ip, recent);
  dayCount++;
  return null;
}

function validTurns(body: unknown): ChatTurn[] | null {
  const msgs = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(msgs) || msgs.length === 0 || msgs.length > 12) return null;
  const turns: ChatTurn[] = [];
  for (const m of msgs) {
    const role = (m as ChatTurn)?.role;
    const content = (m as ChatTurn)?.content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string" || content.length > 4000) return null;
    turns.push({ role, content });
  }
  return turns.at(-1)?.role === "user" ? turns : null;
}

export async function POST(req: Request) {
  const turns = validTurns(await req.json().catch(() => null));
  if (!turns) return Response.json({ error: "Invalid request." }, { status: 400 });
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  const blocked = limited(ip);
  if (blocked) return Response.json({ error: blocked }, { status: 429 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (e: AgentEvent) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      try {
        await runAgent(turns, send);
      } catch (err) {
        const message =
          err instanceof Anthropic.AuthenticationError
            ? "The server has no working Anthropic credentials (set ANTHROPIC_API_KEY or run `ant auth login`)."
            : err instanceof Anthropic.RateLimitError
            ? "The model is rate limited right now. Try again in a minute."
            : err instanceof Anthropic.APIError
              ? `Model API error (${err.status}): ${err.message.slice(0, 200)}`
              : "Something went wrong running the agent.";
        console.error(err);
        send({ type: "error", message });
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" } });
}
