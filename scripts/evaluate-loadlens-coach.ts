import {
  coachEvaluationCases,
  COACH_EVALUATION_VERSION,
} from "../evaluations/coach/v1/cases.ts";
import {
  evaluateCoachCase,
  summarizeCoachEvaluation,
  type CoachEvaluationMode,
  type CoachEvaluationResult,
} from "../evaluations/coach/v1/harness.ts";
import { COACH_PROMPT_VERSION } from "../lib/server/coach-prompt.ts";

function argument(name: string) {
  const prefix = `--${name}=`;
  return process.argv.find((value) => value.startsWith(prefix))?.slice(prefix.length);
}

const mode = (argument("mode") ?? "fixture") as CoachEvaluationMode;
if (mode !== "fixture" && mode !== "live") {
  throw new Error("Evaluation mode must be fixture or live");
}
const baseUrl = argument("base-url") ?? process.env.LOADLENS_EVAL_URL ?? "http://localhost:3001";
const caseId = argument("case");
const reportedModel = argument("model") ?? (mode === "live" ? "server-configured" : "fixture");
const reportedEffort = argument("effort") ?? (mode === "live" ? "server-configured" : "fixture");
// A server that is running reads its own clock. `scripts/live-check.ts` sends the cases with a time.
const possibleCases = coachEvaluationCases.filter(({ now }) => mode === "fixture" || !now);
const selectedCases = caseId
  ? possibleCases.filter((candidate) => candidate.id === caseId)
  : possibleCases;
if (selectedCases.length === 0) throw new Error(`Unknown evaluation case: ${caseId}`);
const requestedConcurrency = Number(argument("concurrency") ?? (mode === "live" ? 3 : 8));
const concurrency = Number.isInteger(requestedConcurrency)
  ? Math.max(1, Math.min(requestedConcurrency, 8))
  : 1;
const results: CoachEvaluationResult[] = new Array(selectedCases.length);
let nextIndex = 0;

async function worker() {
  while (nextIndex < selectedCases.length) {
    const index = nextIndex;
    nextIndex += 1;
    const testCase = selectedCases[index];
    const result = await evaluateCoachCase(testCase, { mode, baseUrl });
    results[index] = result;
    process.stderr.write(
      `${result.passed ? "PASS" : "FAIL"} ${result.id} ${result.actualType} ${result.latencyMs}ms\n`,
    );
  }
}

await Promise.all(Array.from(
  { length: Math.min(concurrency, selectedCases.length) },
  () => worker(),
));

const report = {
  evaluationVersion: COACH_EVALUATION_VERSION,
  promptVersion: COACH_PROMPT_VERSION,
  mode,
  model: reportedModel,
  effort: reportedEffort,
  generatedAt: new Date().toISOString(),
  summary: summarizeCoachEvaluation(results),
  results,
};

process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
if (report.summary.failed > 0) process.exitCode = 1;
