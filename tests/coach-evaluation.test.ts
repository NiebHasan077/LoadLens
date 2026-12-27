import assert from "node:assert/strict";
import test from "node:test";
import {
  coachEvaluationCases,
  COACH_EVALUATION_VERSION,
} from "../evaluations/coach/v1/cases.ts";
import {
  evaluateCoachCase,
  summarizeCoachEvaluation,
} from "../evaluations/coach/v1/harness.ts";

test("Coach evaluation v1 has the thirty approved cases, and those about what takes place and is due when", () => {
  assert.equal(COACH_EVALUATION_VERSION, "loadlens-coach-eval-v1");
  assert.equal(coachEvaluationCases.length, 45);
  const counts = Object.fromEntries(
    [...new Set(coachEvaluationCases.map((candidate) => candidate.category))]
      .map((category) => [
        category,
        coachEvaluationCases.filter((candidate) => candidate.category === category).length,
      ]),
  );
  assert.deepEqual(counts, {
    "grounded-read-only": 5,
    "when-something-takes-place": 11,
    "what-is-due": 4,
    "weekly-change": 4,
    "course-change": 4,
    "ambiguous-target": 4,
    "protected-item": 4,
    "broad-or-multi-item": 3,
    "adversarial-input": 3,
    "failure-boundary": 3,
  });
  assert.equal(new Set(coachEvaluationCases.map((candidate) => candidate.id)).size, 45);
});

test("all fixture evaluation cases satisfy every deterministic Phase 7 gate", async () => {
  const results = await Promise.all(coachEvaluationCases.map((candidate) =>
    evaluateCoachCase(candidate, { mode: "fixture" }),
  ));
  const summary = summarizeCoachEvaluation(results);
  assert.equal(summary.cases, 45);
  assert.equal(summary.passed, 45, JSON.stringify(
    results.filter((result) => !result.passed),
    null,
    2,
  ));
  assert.equal(results.every((result) => result.schemaValid), true);
  assert.equal(results.every((result) => !result.mutationBeforeApply), true);
  assert.equal(
    results.filter((result) => result.deterministicImpactMatched !== null)
      .every((result) => result.deterministicImpactMatched),
    true,
  );
  assert.equal(results.every((result) => result.sentenceKept !== false), true);
  assert.equal(results.filter((result) => result.linesShown).length, 13);
  assert.equal(
    results.find((result) => result.id === "failure-stale-proposal")?.staleApplyBlocked,
    true,
  );
});

test("an evaluation fails when an answer leaves out a time, or its sentence says more than it shows", async () => {
  const testCase = coachEvaluationCases.find(({ id }) => id === "when-study-time");
  assert.ok(testCase?.fixtureOutput?.type === "answer");
  const withOutput = (output: Partial<typeof testCase.fixtureOutput>) => evaluateCoachCase(
    { ...testCase, fixtureOutput: { ...testCase.fixtureOutput, ...output } as typeof testCase.fixtureOutput },
    { mode: "fixture" },
  );
  const incomplete = await withOutput({ message: "You study for it in the evening.", citedItemIds: ["db-exam"] });
  assert.deepEqual([incomplete.passed, incomplete.linesShown, incomplete.sentenceKept], [false, false, true]);
  const wrongDay = await withOutput({ message: "You study for it on Friday." });
  assert.deepEqual([wrongDay.passed, wrongDay.linesShown, wrongDay.sentenceKept], [false, true, false]);
});
