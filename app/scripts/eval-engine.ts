/**
 * Engine eval: does the governed metric layer reproduce independently written SQL?
 * No LLM involved; runs offline. Exits non-zero on any mismatch.
 *
 *   npm run eval:engine
 */
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { query } from "../lib/db";
import { runMetric, type MetricRequest } from "../lib/metrics";

interface Question {
  id: string;
  question: string;
  answer: "number" | "text" | "not_governed";
  tolerance?: number;
  truth_sql?: string;
  engine?: MetricRequest & { pick: string };
}

const file = path.join(process.cwd(), "..", "evals", "questions.yaml");
const questions = YAML.parse(fs.readFileSync(file, "utf8")) as Question[];

function close(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
}

let failures = 0;
let checked = 0;
for (const q of questions) {
  if (!q.engine || !q.truth_sql) continue;
  checked++;
  const [truthRow] = await query(q.truth_sql);
  const truth = Object.values(truthRow)[0];
  const { pick, ...req } = q.engine;
  const result = await runMetric(req);
  const got = result.rows[0]?.[pick];
  const ok =
    q.answer === "number"
      ? typeof got === "number" && typeof truth === "number" && close(got, truth, q.tolerance ?? 1e-9)
      : String(got).toLowerCase() === String(truth).toLowerCase();
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${q.id.padEnd(28)} engine=${JSON.stringify(got)}  truth=${JSON.stringify(truth)}`);
  if (!ok) console.log(result.sql, result.params);
}
console.log(`\n${checked - failures}/${checked} governed metric calls match independent SQL.`);
process.exit(failures ? 1 : 0);
