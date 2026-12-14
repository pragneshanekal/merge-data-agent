"use client";

import { useCallback, useEffect, useState } from "react";

type Row = Record<string, unknown>;
type Evidence = { kind: "rows"; caption: string; rows: Row[] } | { kind: "sql"; caption: string; sql: string; params?: unknown[] };
type Step = { title: string; tool: string | null; reads: string[]; gold: string[]; explain: string; evidence: Evidence[] };
type Walkthrough = {
  id: string;
  team: string;
  question: string;
  steps: Step[];
  governed: { answer: string; detail: string };
  naive: { answer: string; sql: string; why: string };
};
type LayerNode = { name: string; rows: number; description: string };
type Overview = { meta: LayerNode[]; gold: LayerNode[]; walkthroughs: Walkthrough[] };

const TOOLS = ["search_catalog", "list_metrics", "describe_metric", "describe_table", "data_freshness", "query_metric"];

function cell(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

function RowsTable({ rows }: { rows: Row[] }) {
  if (rows.length === 0) return <p className="muted">No rows.</p>;
  const cols = Object.keys(rows[0]);
  return (
    <div className="rows-wrap">
      <table className="rows">
        <thead>
          <tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{cols.map((c) => <td key={c}>{cell(r[c])}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Inspector({ table, onClose }: { table: string; onClose: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  useEffect(() => {
    setRows(null);
    fetch(`/api/metadata?table=${table}`).then((r) => r.json()).then((j) => setRows(j.rows ?? []));
  }, [table]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="inspector-backdrop" onClick={onClose}>
      <div className="inspector" onClick={(e) => e.stopPropagation()}>
        <div className="inspector-head">
          <code>{table}</code>
          <span className="muted">{rows ? `${rows.length} row(s) shown` : "loading…"}</span>
          <button onClick={onClose}>Close</button>
        </div>
        {rows && <RowsTable rows={rows} />}
      </div>
    </div>
  );
}

export default function HowItWorks() {
  const [data, setData] = useState<Overview | null>(null);
  const [wid, setWid] = useState("paid");
  const [stepIdx, setStepIdx] = useState(0);
  const [inspect, setInspect] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/walkthrough").then((r) => r.json()).then(setData);
  }, []);

  const w = data?.walkthroughs.find((x) => x.id === wid);
  const last = w ? w.steps.length : 0; // index `last` = the outcome view
  const go = useCallback((i: number) => setStepIdx(Math.max(0, Math.min(last, i))), [last]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (inspect) return;
      if (e.key === "ArrowRight") go(stepIdx + 1);
      if (e.key === "ArrowLeft") go(stepIdx - 1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go, stepIdx, inspect]);

  if (!data || !w) return <div className="hiw"><p className="muted">Loading the metadata layer…</p></div>;

  const step = stepIdx < last ? w.steps[stepIdx] : null;
  const seen = w.steps.slice(0, Math.min(stepIdx, last));
  const state = (kind: "tool" | "meta" | "gold", name: string) => {
    const has = (s: Step) => (kind === "tool" ? s.tool === name : kind === "meta" ? s.reads.includes(name) : s.gold.includes(name));
    if (step && has(step)) return "node active";
    if (seen.some(has) || (!step && w.steps.some(has))) return "node seen";
    return "node";
  };

  return (
    <div className="hiw">
      <header className="hiw-head">
        <h1>How the metadata layer gives the agent context</h1>
        <p>
          The agent never guesses what a business word means or which table to query. It reads a layer of ordinary tables that describe the gold
          tables: what words mean, how each metric is defined, how tables join, and whether the data passed its tests. Pick a question and step
          through what the agent reads. Every row and number below comes from the live database.
        </p>
      </header>

      <div className="scenarios">
        {data.walkthroughs.map((x) => (
          <button
            key={x.id}
            className={x.id === wid ? "scenario active" : "scenario"}
            onClick={() => {
              setWid(x.id);
              setStepIdx(0);
            }}
          >
            <span className="team">{x.team}</span>
            {x.question}
          </button>
        ))}
      </div>

      <div className="hiw-body">
        <section className="diagram" aria-label="Layers">
          <div className="lane">
            <h3>Agent tools</h3>
            {TOOLS.map((t) => (
              <div key={t} className={state("tool", t)}>
                <code>{t}</code>
              </div>
            ))}
          </div>
          <div className="lane-arrow">→</div>
          <div className="lane meta">
            <h3>Metadata layer</h3>
            {data.meta.map((m) => (
              <button key={m.name} className={state("meta", m.name)} title={m.description} onClick={() => setInspect(m.name)}>
                <code>{m.name}</code>
                <span className="count">{m.rows}</span>
              </button>
            ))}
            <p className="lane-note">Click any table to see its rows.</p>
          </div>
          <div className="lane-arrow">→</div>
          <div className="lane">
            <h3>Gold layer (dbt)</h3>
            {data.gold.map((g) => (
              <div key={g.name} className={state("gold", g.name)} title={g.description}>
                <code>{g.name}</code>
                <span className="count">{g.rows.toLocaleString()}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="steps-panel">
          <ol className="stepper">
            {w.steps.map((s, i) => (
              <li key={i}>
                <button className={i === stepIdx ? "active" : i < stepIdx ? "done" : ""} onClick={() => go(i)}>
                  <span className="num">{i + 1}</span>
                  {s.title}
                </button>
              </li>
            ))}
            <li>
              <button className={stepIdx === last ? "active" : ""} onClick={() => go(last)}>
                <span className="num">✓</span>
                Answer vs. no metadata
              </button>
            </li>
          </ol>

          {step ? (
            <div className="step-card">
              <div className="step-meta">
                {step.tool && (
                  <span className="pill tool">
                    tool <code>{step.tool}</code>
                  </span>
                )}
                {step.reads.map((r) => (
                  <span key={r} className="pill meta">
                    reads <code>{r}</code>
                  </span>
                ))}
                {step.gold.map((g) => (
                  <span key={g} className="pill gold">
                    queries <code>{g}</code>
                  </span>
                ))}
              </div>
              <h2>{step.title}</h2>
              <p>{step.explain}</p>
              {step.evidence.map((e, i) => (
                <div key={i} className="evidence">
                  <div className="caption">{e.caption}</div>
                  {e.kind === "rows" ? (
                    <RowsTable rows={e.rows} />
                  ) : (
                    <>
                      <pre>{e.sql}</pre>
                      {e.params && e.params.length > 0 && <p className="muted">params: {JSON.stringify(e.params)}</p>}
                    </>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="outcome">
              <div className="with">
                <div className="label">With the metadata layer</div>
                <div className="big">{w.governed.answer}</div>
                <p className="muted">{w.governed.detail}</p>
              </div>
              <div className="without">
                <div className="label">Without it: a plausible text-to-SQL query</div>
                <div className="big">{w.naive.answer}</div>
                <pre>{w.naive.sql}</pre>
                <p>{w.naive.why}</p>
              </div>
            </div>
          )}

          <div className="nav-buttons">
            <button onClick={() => go(stepIdx - 1)} disabled={stepIdx === 0}>
              ← Back
            </button>
            <span className="muted">Arrow keys work too</span>
            <button onClick={() => go(stepIdx + 1)} disabled={stepIdx === last}>
              Next →
            </button>
          </div>
        </section>
      </div>

      <section className="pipeline">
        <h2>Where the layer comes from</h2>
        <div className="pipe">
          <div className="pipe-box">
            <h4>Written once, next to the code</h4>
            <ul>
              <li>dbt model YAML: descriptions, grain, keys, joins, allowed values</li>
              <li><code>metrics.yml</code>: governed metric contracts</li>
              <li><code>glossary.yml</code>: business words and synonyms</li>
              <li>dbt build results: test status per table</li>
            </ul>
          </div>
          <div className="pipe-arrow">→</div>
          <div className="pipe-box">
            <h4>Checked before publishing</h4>
            <ul>
              <li>every column documented, nothing documented that doesn&apos;t exist</li>
              <li>data values inside each column&apos;s allowed values</li>
              <li>many-to-one joins really unique on the &ldquo;one&rdquo; side</li>
              <li>every metric&apos;s expression and dimensions run</li>
              <li>every glossary target exists</li>
            </ul>
          </div>
          <div className="pipe-arrow">→</div>
          <div className="pipe-box">
            <h4>Served as tables</h4>
            <ul>
              <li>
                {data.meta.length} <code>meta_*</code> tables beside {data.gold.length} gold tables in one read-only database
              </li>
              <li>the same tools read them from the web app and from MCP clients</li>
              <li>the agent can join to them with SQL, like any other table</li>
            </ul>
          </div>
        </div>
      </section>

      {inspect && <Inspector table={inspect} onClose={() => setInspect(null)} />}
    </div>
  );
}
