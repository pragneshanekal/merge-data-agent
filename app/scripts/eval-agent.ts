/**
 * Agent eval: ask the agent every question in evals/questions.yaml and grade it.
 * Needs ANTHROPIC_API_KEY. Each question costs one agent run (a few model calls).
 *
 *   npm run eval:agent                 # all questions
 *   npm run eval:agent -- fin_arr      # only ids containing "fin_arr"
 *
 * Grading reads the agent's final "ANSWER: ..." line:
 *   number        within relative tolerance (default 1%); 0-1 truths also accept percentages
 *   text          contains the expected value (case- and underscore-insensitive)
 *   not_governed  answer is NOT_GOVERNED
 * Results are written to evals/results/<timestamp>.json
 */
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { runAgent } from "../lib/agent";
import { query } from "../lib/db";

interface Question {
  id: string;
  team: string;
  story?: string;
  question: string;
  answer: "number" | "text" | "not_governed";
  tolerance?: number;
  truth_sql?: string;
}

const EVAL_SUFFIX =
  "\n\n(Evaluation run: after your normal answer, add a final line `ANSWER: <value>` with just the number " +
  "(no units or commas; ratios as decimals) or the name asked for. If the question has no governed definition, write `ANSWER: NOT_GOVERNED`.)";

const root = path.join(process.cwd(), "..", "evals");
const filter = process.argv[2];
const questions = (YAML.parse(fs.readFileSync(path.join(root, "questions.yaml"), "utf8")) as Question[]).filter(
  (q) => !filter || q.id.includes(filter),
);

function norm(s: string): string {
  return s.toLowerCase().replace(/[_\s]+/g, " ").trim();
}

function grade(q: Question, answer: string | null, truth: unknown): boolean {
  if (answer === null) return false;
  if (q.answer === "not_governed") return /not_governed/i.test(answer);
  if (q.answer === "text") return norm(answer).includes(norm(String(truth)));
  const got = Number(answer.replace(/[,$%\s]/g, ""));
  const want = Number(truth);
  if (!Number.isFinite(got)) return false;
  const tol = q.tolerance ?? 0.01;
  const ok = (g: number) => Math.abs(g - want) <= tol * Math.max(1e-9, Math.abs(want)) || Math.abs(g - want) < 1e-6;
  return ok(got) || (Math.abs(want) <= 1 && ok(got / 100));
}

const results = [];
let passed = 0;
for (const q of questions) {
  const truth = q.truth_sql ? Object.values((await query(q.truth_sql))[0])[0] : "NOT_GOVERNED";
  const tools: string[] = [];
  const started = Date.now();
  let text = "";
  let error: string | null = null;
  try {
    text = await runAgent([{ role: "user", content: q.question + EVAL_SUFFIX }], (e) => {
      if (e.type === "tool_call") tools.push(e.name);
      if (e.type === "error") error = e.message;
    });
  } catch (e) {
    error = (e as Error).message;
  }
  const m = text.match(/ANSWER:\s*`?([^`\n]+)`?\s*$/im);
  const answer = m ? m[1].trim() : null;
  const ok = grade(q, answer, truth);
  passed += ok ? 1 : 0;
  results.push({ id: q.id, team: q.team, story: q.story ?? null, ok, answer, truth, tools, seconds: (Date.now() - started) / 1000, error });
  console.log(`${ok ? "PASS" : "FAIL"}  ${q.id.padEnd(28)} answer=${answer}  truth=${JSON.stringify(truth)}  tools=${tools.join(">")}`);
}

const outDir = path.join(root, "results");
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
fs.writeFileSync(out, JSON.stringify({ passed, total: questions.length, results }, null, 2));
console.log(`\n${passed}/${questions.length} correct. Details: ${path.relative(process.cwd(), out)}`);
process.exit(passed === questions.length ? 0 : 1);
