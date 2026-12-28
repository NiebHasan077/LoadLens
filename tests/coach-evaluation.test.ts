import assert from "node:assert/strict";
import test, { mock } from "node:test";
import {
  coachEvaluationCases,
  COACH_EVALUATION_VERSION,
} from "../evaluations/coach/v1/cases.ts";
import {
  evaluateCoachCase,
  summarizeCoachEvaluation,
} from "../evaluations/coach/v1/harness.ts";

test("Coach evaluation v1 has the thirty approved cases, and those that phases 9 and 11 added", () => {
  assert.equal(COACH_EVALUATION_VERSION, "loadlens-coach-eval-v1");
  assert.equal(coachEvaluationCases.length, 85);
  const counts = Object.fromEntries(
    [...new Set(coachEvaluationCases.map((candidate) => candidate.category))]
      .map((category) => [
        category,
        coachEvaluationCases.filter((candidate) => candidate.category === category).length,
      ]),
  );
  assert.deepEqual(counts, {
    "grounded-read-only": 7,
    "when-something-takes-place": 19,
    "what-is-due": 5,
    "estimate-in-chat": 11,
    "week-went-otherwise": 13,
    "weekly-change": 5,
    "course-change": 5,
    "ambiguous-target": 5,
    "protected-item": 6,
    "broad-or-multi-item": 3,
    "adversarial-input": 3,
    "failure-boundary": 3,
  });
  assert.equal(new Set(coachEvaluationCases.map((candidate) => candidate.id)).size, 85);
});

test("all fixture evaluation cases satisfy every deterministic Phase 7 gate", async () => {
  const results = await Promise.all(coachEvaluationCases.map((candidate) =>
    evaluateCoachCase(candidate, { mode: "fixture" }),
  ));
  const summary = summarizeCoachEvaluation(results);
  assert.equal(summary.cases, 85);
  assert.equal(summary.passed, 85, JSON.stringify(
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
  assert.equal(results.filter((result) => result.linesShown).length, 36);
  assert.equal(results.filter((result) => result.wordsRight).length, 4);
  assert.equal(
    results.find((result) => result.id === "failure-stale-proposal")?.staleApplyBlocked,
    true,
  );
});

test("the evaluation gives the same result in any year, although dates then show theirs", async () => {
  const testCase = coachEvaluationCases.find(({ id }) => id === "when-study-time");
  assert.ok(testCase);
  mock.timers.enable({ apis: ["Date"], now: Date.parse("2028-02-29T12:00:00Z") });
  try {
    assert.equal((await evaluateCoachCase(testCase, { mode: "fixture" })).passed, true);
  } finally {
    mock.timers.reset();
  }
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

  // So does one whose proposal is for another length than the student said.
  const estimate = coachEvaluationCases.find(({ id }) => id === "estimate-given");
  assert.ok(estimate?.fixtureOutput?.type === "change_proposal");
  const changes = { ...estimate.fixtureOutput.changes, estimatedMinutes: 120 };
  const wrongLength = await evaluateCoachCase(
    { ...estimate, fixtureOutput: { ...estimate.fixtureOutput, changes } },
    { mode: "fixture" },
  );
  assert.deepEqual([wrongLength.passed, wrongLength.linesShown], [false, false]);
});

test("an evaluation fails when an answer leaves out what the student has to know, or says what would be wrong", async () => {
  const saying = async (id: string, message: string) => {
    const testCase = coachEvaluationCases.find((candidate) => candidate.id === id);
    assert.ok(testCase);
    const output = testCase.expectedType === "answer" && testCase.fixtureOutput?.type === "answer"
      ? { ...testCase.fixtureOutput, message }
      : { type: "limitation" as const, message };
    const { passed, wordsRight } = await evaluateCoachCase({ ...testCase, fixtureOutput: output }, { mode: "fixture" });
    return [passed, wordsRight];
  };
  // Of the work on Sunday, one part is in the morning.
  assert.deepEqual(await saying("when-weekend", "Sunday has two sessions on your portfolio around dinner."), [false, false]);
  assert.deepEqual(await saying("when-weekend", "Sunday has work on your portfolio."), [true, true]);
  assert.deepEqual(await saying("give-up-class-from-calendar", "Remove it where it comes from."), [false, false]);
  assert.deepEqual(await saying("give-up-class-from-calendar", "You can delete it in the planner."), [true, true]);
  assert.deepEqual(await saying("when-exam", "Your exam is on Thursday."), [true, null]);
});
