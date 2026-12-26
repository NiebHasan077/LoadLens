import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

// `scripts/live-check.ts` spends money when it runs for real, so what it sends
// and when it stops is checked here, where Claude's part is played by the script
// itself and the network is refused.

const root = fileURLToPath(new URL("..", import.meta.url));

type Route = "taskDraft" | "syllabus" | "schedule" | "coach";
type Report = {
  dryRun: boolean;
  spentUsd: number;
  checks: Record<string, unknown> & {
    coach: { summary: { cases: number }; skippedForBudget: number };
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
    // Two plans, each asked for again until its attempts are used up, because
    // the stand-in's answer is no plan. Two of the 30 cases never ask Claude.
    assert.deepEqual(
      Object.fromEntries(Object.entries(report.usage).map(([route, { providerRequests }]) => [route, providerRequests])),
      { taskDraft: 1, syllabus: 1, schedule: 6, coach: 28 },
    );
    assert.equal(report.checks.coach.summary.cases, 30);
    assert.equal(report.checks.coach.skippedForBudget, 0);
    // 1,000 tokens in at 4 dollars a million and 200 out at 20 dollars a million.
    assert.equal(report.spentUsd, Number((36 * 0.008).toFixed(4)));
    assert.doesNotMatch(run.stdout + run.stderr, /sk-ant-/u);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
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
  assert.ok(usage.coach.providerRequests > 20, `sent ${usage.coach.providerRequests} Coach requests`);
  assert.ok(checks.coach.skippedForBudget > 0, "a small budget cannot pay for every Coach case");
  assert.ok(spentUsd > 0 && spentUsd <= 0.5, `spent ${spentUsd}`);
});

test("the live check refuses to start without a budget or a key", async () => {
  const [noBudget, noKey] = await Promise.all([runLiveCheck("--dry-run"), runLiveCheck("--budget-usd=2")]);
  assert.equal(noBudget.code, 1);
  assert.match(noBudget.stderr, /Give the owner's budget/u);
  assert.equal(noKey.code, 1);
  assert.match(noKey.stderr, /ANTHROPIC_API_KEY is not set/u);
});
