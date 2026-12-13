"use client";

import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type Step = { id: string; name: string; input: unknown; ok?: boolean; result?: unknown };
type Turn = { role: "user" | "assistant"; content: string; steps?: Step[]; error?: string; pending?: boolean };
type CatalogInfo = {
  metrics: { name: string; label: string; owner: string; description: string; aggregation: string }[];
  tables: { name: string; grain: string; rows: number }[];
  glossary_terms: number;
  quality: { data_as_of: string; tests: number; warnings: number; failures: number; built_at: string };
};

const EXAMPLES: Record<string, string[]> = {
  Finance: [
    "Did any customer get invoiced for more Unified accounts than we can account for?",
    "Gateway tokens went up in October but revenue didn't. Why?",
    "What's our ARR?",
  ],
  "Customer Success": [
    "Which enterprise customers look at risk right now?",
    "Give me an account review of Halcyon Payroll.",
  ],
  Product: [
    "Which HRIS integrations struggle most in Merge Link, and why?",
    "What happened to Workday connections in the fall?",
  ],
  GTM: [
    "Which customers with lots of HRIS and ticketing connections haven't adopted Agent Handler?",
    "Who owns the most paid connections?",
  ],
};

const TOOL_LABEL: Record<string, string> = {
  search_catalog: "Looked up terms",
  list_metrics: "Listed metrics",
  describe_metric: "Read metric definition",
  describe_table: "Read table metadata",
  query_metric: "Governed metric",
  customer_360: "Customer 360",
  data_freshness: "Checked freshness",
  run_sql: "Ad-hoc SQL",
};

function StepView({ step }: { step: Step }) {
  const [open, setOpen] = useState(false);
  const r = step.result as Record<string, unknown> | undefined;
  const input = step.input as Record<string, unknown>;
  let title = TOOL_LABEL[step.name] ?? step.name;
  let detail: React.ReactNode = null;
  let badge: React.ReactNode = null;

  if (step.name === "query_metric" && r && !("error" in r)) {
    title = `${r.label as string}`;
    badge = <span className="badge governed">governed</span>;
    detail = (
      <>
        <p className="def">{r.definition as string}</p>
        <p className="meta">
          {r.semantics as string} · owner {r.owner as string} · data as of {r.data_as_of as string} · {r.row_count as number} row(s)
        </p>
        <pre>{r.sql as string}</pre>
        {(r.params as unknown[]).length > 0 && <p className="meta">params: {JSON.stringify(r.params)}</p>}
      </>
    );
  } else if (step.name === "run_sql" && r && !("error" in r)) {
    badge = <span className="badge adhoc">not governed</span>;
    detail = <pre>{r.sql as string}</pre>;
  } else if (step.name === "search_catalog") {
    title = `Looked up “${input.query as string}”`;
    const g = (r?.glossary as { term: string; maps_to: string | null; maps_to_type: string }[]) ?? [];
    detail = g.length ? (
      <ul>
        {g.map((x) => (
          <li key={x.term}>
            <b>{x.term}</b> → {x.maps_to_type === "none" ? "no governed definition" : `${x.maps_to_type} ${x.maps_to}`}
          </li>
        ))}
      </ul>
    ) : (
      <p className="meta">No glossary match; {((r?.metrics as unknown[]) ?? []).length} metric match(es).</p>
    );
  } else if (step.name === "customer_360") {
    title = `Customer 360: ${input.customer as string}`;
  } else if (step.name === "describe_table" || step.name === "describe_metric") {
    title = `${TOOL_LABEL[step.name]}: ${(input.table ?? input.metric) as string}`;
  }
  if (r && "error" in r) {
    badge = <span className="badge err">error</span>;
    detail = <p className="meta">{r.error as string}</p>;
  }

  return (
    <div className="step">
      <button className="step-head" onClick={() => setOpen(!open)}>
        <span className={`dot ${step.ok === undefined ? "run" : step.ok ? "ok" : "bad"}`} />
        <span className="step-title">{title}</span>
        {badge}
        <span className="chev">{open ? "–" : "+"}</span>
      </button>
      {open && (
        <div className="step-body">
          {detail}
          <details>
            <summary>raw input / output</summary>
            <pre>{JSON.stringify({ input: step.input, output: step.result }, null, 2).slice(0, 6000)}</pre>
          </details>
        </div>
      )}
    </div>
  );
}

export default function Home() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<CatalogInfo | null>(null);
  const [showMetrics, setShowMetrics] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch("/api/catalog").then((r) => r.json()).then(setInfo).catch(() => {});
  }, []);
  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [turns]);

  async function ask(question: string) {
    if (!question.trim() || busy) return;
    setBusy(true);
    setInput("");
    const history = [...turns.filter((t) => !t.error && !t.pending), { role: "user" as const, content: question }];
    const payload = history.slice(-11).map(({ role, content }) => ({ role, content }));
    setTurns([...history, { role: "assistant", content: "", steps: [], pending: true }]);

    const update = (fn: (t: Turn) => Turn) => setTurns((prev) => [...prev.slice(0, -1), fn(prev[prev.length - 1])]);
    try {
      const res = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: payload }) });
      if (!res.ok || !res.body) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        update((t) => ({ ...t, pending: false, error: err.error }));
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === "tool_call") update((t) => ({ ...t, steps: [...(t.steps ?? []), { id: e.id, name: e.name, input: e.input }] }));
          if (e.type === "tool_result")
            update((t) => ({ ...t, steps: (t.steps ?? []).map((s) => (s.id === e.id ? { ...s, ok: e.ok, result: e.result } : s)) }));
          if (e.type === "answer") update((t) => ({ ...t, content: e.text, pending: false }));
          if (e.type === "error") update((t) => ({ ...t, error: e.message, pending: false }));
        }
      }
    } catch {
      update((t) => ({ ...t, pending: false, error: "Network error." }));
    } finally {
      update((t) => ({ ...t, pending: false }));
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <aside>
        <h1>Data agent</h1>
        <p className="lede">
          Asks business questions of a unified-API company&apos;s warehouse through <b>governed metrics</b> and a queryable <b>metadata layer</b>,
          and shows its work.
        </p>
        <p className="note">Unofficial demo. All data is synthetic (Jun–Nov 2026); customer names are fictional.</p>
        {info && (
          <div className="stats">
            <div><b>{info.metrics.length}</b> metrics</div>
            <div><b>{info.tables.length}</b> gold tables</div>
            <div><b>{info.glossary_terms}</b> glossary terms</div>
            <div><b>{info.quality.tests}</b> dbt tests{info.quality.warnings ? `, ${info.quality.warnings} warning` : ""}</div>
            <div className="asof">data as of {info.quality.data_as_of}</div>
          </div>
        )}
        {Object.entries(EXAMPLES).map(([team, qs]) => (
          <div key={team} className="examples">
            <h3>{team}</h3>
            {qs.map((q) => (
              <button key={q} disabled={busy} onClick={() => ask(q)}>
                {q}
              </button>
            ))}
          </div>
        ))}
        {info && (
          <div className="examples">
            <h3>
              <button className="link" onClick={() => setShowMetrics(!showMetrics)}>
                {showMetrics ? "Hide" : "Show"} metric catalog
              </button>
            </h3>
            {showMetrics &&
              info.metrics.map((m) => (
                <div key={m.name} className="metric" title={m.description}>
                  <code>{m.name}</code>
                  <span>
                    {m.owner} · {m.aggregation}
                  </span>
                </div>
              ))}
          </div>
        )}
      </aside>

      <main>
        <div className="thread">
          {turns.length === 0 && (
            <div className="empty">
              <h2>Ask about linked accounts, Merge Link, syncs, Agent Handler, Gateway or billing.</h2>
              <p>
                Business words like “paid connections” or “broken integrations” are resolved through the glossary first. Every number comes from a
                governed metric or is labeled as ad-hoc SQL. Open any step to see the definition and SQL.
              </p>
            </div>
          )}
          {turns.map((t, i) =>
            t.role === "user" ? (
              <div key={i} className="q">{t.content}</div>
            ) : (
              <div key={i} className="a">
                {(t.steps?.length ?? 0) > 0 && (
                  <div className="steps">
                    {t.steps!.map((s) => (
                      <StepView key={s.id} step={s} />
                    ))}
                  </div>
                )}
                {t.pending && <div className="thinking">Working…</div>}
                {t.content && (
                  <div className="answer">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{t.content}</ReactMarkdown>
                  </div>
                )}
                {t.error && <div className="error">{t.error}</div>}
              </div>
            ),
          )}
          <div ref={bottom} />
        </div>
        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            ask(input);
          }}
        >
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Ask a business question…" disabled={busy} maxLength={1000} />
          <button disabled={busy || !input.trim()}>Ask</button>
        </form>
      </main>
    </div>
  );
}
