import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { coachEvaluationCases } from "../evaluations/coach/v1/cases.ts";

// `scripts/live-check.ts` spends money when it runs for real, so what it sends
// and when it stops is checked here, where Claude's part is played by the script
// itself and the network is refused.

const root = fileURLToPath(new URL("..", import.meta.url));

type Route = "taskDraft" | "syllabus" | "schedule" | "coach";
type PlanCheck = {
  plan: {
    days: Record<string, { minutes: number; ends: string }>;
    wishesRead: { kind: string; minutesAgainst: number; minutesInOwnPlan: number }[];
  };
};
type Report = {
  dryRun: boolean;
  spentUsd: number;
  checks: Record<string, unknown> & {
    taskDrafts: { cases: number; sent: number; passed: number; results: { chosenHour: string | null; said: string[] }[] };
    schedule: PlanCheck;
    scheduleWithWishes: PlanCheck;
    coach: {
      summary: { cases: number };
      skippedForBudget: number;
      results: { id: string; passed: boolean; said: string[] }[];
    };
  };
  usage: Record<Route, { providerRequests: number; costUsd: number }>;
};

function runLiveCheck(...options: string[]) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  delete env.NODE_TEST_CONTEXT;
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        "--import",
        "./tests/helpers/network-guard.ts",
        "scripts/live-check.ts",
        ...options,
      ],
      { cwd: root, env, maxBuffer: 10_000_000 },
      (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }),
    );
  });
}

test("the live check sends each AI feature's requests and adds up what they cost", async () => {
  const folder = await mkdtemp(path.join(tmpdir(), "loadlens-live-check-"));
  try {
    const file = path.join(folder, "report.json");
    // The budget that QUICKSTART.md names has to be enough for all of them.
    const run = await runLiveCheck("--dry-run", "--budget-usd=4", `--out=${file}`);
    assert.equal(run.code, 0, run.stderr);
    const report = JSON.parse(await readFile(file, "utf8")) as Report;
    assert.deepEqual(JSON.parse(run.stdout), report);

    assert.equal(report.dryRun, true);
    // Each task in a student's words has the deadline that LoadLens should make of it, by the
    // clock of that task where it has one.
    const { cases, passed, results, sent: sentDrafts } = report.checks.taskDrafts;
    assert.deepEqual([sentDrafts, passed], [cases, cases]);
    assert.ok(results.some(({ chosenHour }) => chosenHour === "the end of the day before"));

    // Two of the Coach's cases never ask Claude.
    const requests = { taskDraft: cases, syllabus: 1, schedule: 2, coach: coachEvaluationCases.length - 2 };
    assert.deepEqual(
      Object.fromEntries(Object.entries(report.usage).map(([route, { providerRequests }]) => [route, providerRequests])),
      requests,
    );
    assert.equal(report.checks.coach.summary.cases, coachEvaluationCases.length);
    // The stand-in gives the answers that the cases hold, so a case that fails here would waste money.
    assert.deepEqual(report.checks.coach.results.filter((result) => !result.passed), []);
    assert.equal(report.checks.coach.skippedForBudget, 0);
    // 1,000 tokens in at 4 dollars a million and 200 out at 20 dollars a million.
    const sent = Object.values(requests).reduce((total, count) => total + count, 0);
    assert.equal(report.spentUsd, Number((sent * 0.008).toFixed(4)));
    assert.doesNotMatch(run.stdout + run.stderr, /sk-ant-/u);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("the live check tells the days and the wishes of a plan by the student's clock", async () => {
  const run = await runLiveCheck("--dry-run", "--budget-usd=4", "--checks=schedule,scheduleWithWishes");
  assert.equal(run.code, 0, run.stderr);
  const { schedule, scheduleWithWishes } = (JSON.parse(run.stdout) as Report).checks;
  // In UTC, the work of Tuesday evening in Chicago is on Wednesday.
  assert.deepEqual(schedule.plan.days["2026-09-15"], { minutes: 225, ends: "21:00" });
  assert.deepEqual(schedule.plan.wishesRead, []);
  // The stand-in's plan is LoadLens's own, with two hours of work on Friday and
  // an hour after 8 PM on two evenings.
  assert.deepEqual(
    scheduleWithWishes.plan.wishesRead.map(({ kind, minutesAgainst, minutesInOwnPlan }) => [kind, minutesAgainst, minutesInOwnPlan]),
    [["free-day", 120, 120], ["not-after", 120, 120]],
  );
});

test("the live check sends only what it is asked for, and reports what Claude wrote", async () => {
  const run = await runLiveCheck("--dry-run", "--budget-usd=4", "--checks=taskDrafts,coach", "--coach=due-verdict,when-study-time");
  assert.equal(run.code, 0, run.stderr);
  const { checks, usage } = JSON.parse(run.stdout) as Report;
  assert.deepEqual(Object.keys(checks), ["taskDrafts", "coach"]);
  assert.deepEqual([usage.syllabus.providerRequests, usage.schedule.providerRequests, usage.coach.providerRequests], [0, 0, 2]);
  // The words belong to the case that asked for them, although several run at once.
  const saidFor = Object.fromEntries(checks.coach.results.map(({ id, said }) => [id, said.join()]));
  assert.deepEqual(Object.keys(saidFor).sort(), ["due-verdict", "when-study-time"]);
  assert.match(saidFor["due-verdict"], /"message":"All that is planned fits,/u);
  assert.match(saidFor["when-study-time"], /"message":"You study for it on Tuesday evening/u);
  assert.match(checks.taskDrafts.results[0].said.join(), /"partOfDay":"morning"/u);
});

test("the live check starts no request that could take it past its budget", async () => {
  const run = await runLiveCheck("--dry-run", "--budget-usd=0.5");
  assert.equal(run.code, 0, run.stderr);
  const { checks, usage, spentUsd } = JSON.parse(run.stdout) as Report;
  assert.equal(checks.syllabus, "skipped");
  assert.equal(checks.schedule, "skipped");
  assert.equal(checks.scheduleWithWishes, "skipped");
  assert.equal(usage.schedule.providerRequests, 0);
  // Three Coach cases run at once. One that does not fit beside the others waits
  // for them, so the cases stop only when the money that is left is too little.
  assert.ok(usage.coach.providerRequests > 12, `sent ${usage.coach.providerRequests} Coach requests`);
  assert.ok(checks.coach.skippedForBudget > 0, "a small budget cannot pay for every Coach case");
  assert.ok(spentUsd > 0 && spentUsd <= 0.5, `spent ${spentUsd}`);
});

test("the live check refuses to start without a budget or a key, or for something that it does not know", async () => {
  const [noBudget, noKey, noCase, noCheck] = await Promise.all([
    runLiveCheck("--dry-run"),
    runLiveCheck("--budget-usd=2"),
    runLiveCheck("--dry-run", "--budget-usd=2", "--coach=when-study-tim"),
    runLiveCheck("--dry-run", "--budget-usd=2", "--checks=coach,plans"),
  ]);
  assert.equal(noBudget.code, 1);
  assert.match(noBudget.stderr, /Give the owner's budget/u);
  assert.equal(noKey.code, 1);
  assert.match(noKey.stderr, /ANTHROPIC_API_KEY is not set/u);
  assert.equal(noCase.code, 1);
  assert.match(noCase.stderr, /--coach names when-study-tim, which is none of/u);
  assert.equal(noCheck.code, 1);
  assert.match(noCheck.stderr, /--checks names plans, which is none of taskDrafts, syllabus/u);
});
