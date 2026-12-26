import assert from "node:assert/strict";
import test from "node:test";
import { parseCoachRequest } from "../lib/loadlens/coach-request.ts";
import { LONGEST_TASK_MINUTES, LONGEST_TITLE } from "../lib/loadlens/planner-items.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { problemWithTask } from "../lib/loadlens/task-form.ts";
import type { FlexibleTask } from "../lib/loadlens/types.ts";
import { task, week } from "./helpers/december-week.ts";

const ESSAY = task("Essay", 180);

/** Whether the Coach takes a week with this task in it. */
function coachTakes(changed: FlexibleTask) {
  const input = week([changed]);
  try {
    parseCoachRequest({
      planner: "weekly",
      message: "What is due first?",
      recentMessages: [],
      selectedTarget: null,
      state: { ...input, plan: buildPlan(input) },
    });
    return true;
  } catch {
    return false;
  }
}

test("a task that is complete has no problem", () => {
  assert.equal(problemWithTask(ESSAY), null);
  assert.equal(problemWithTask({ ...ESSAY, splitting: { allowed: false } }), null);
});

test("a task needs a name, a duration in quarter hours, and time before its deadline", () => {
  assert.equal(problemWithTask({ ...ESSAY, title: "" }), "Give the task a name.");
  for (const estimatedMinutes of [0, -15, 20, 22.5, Number.NaN]) {
    assert.equal(
      problemWithTask({ ...ESSAY, estimatedMinutes }),
      "Duration must be a positive multiple of 15 minutes.",
      String(estimatedMinutes),
    );
  }
  for (const minimumBlockMinutes of [0, 50, 195, Number.NaN]) {
    assert.equal(
      problemWithTask({ ...ESSAY, splitting: { allowed: true, minimumBlockMinutes } }),
      "Minimum block must be a 15-minute multiple no longer than the task.",
      String(minimumBlockMinutes),
    );
  }
  assert.equal(
    problemWithTask({ ...ESSAY, deadlineAt: ESSAY.earliestStartAt }),
    "The deadline must be after the earliest start.",
  );
});

test("the form refuses a task that would stop the Coach for the whole week", () => {
  const atTheLimits = { ...ESSAY, title: "x".repeat(LONGEST_TITLE), estimatedMinutes: LONGEST_TASK_MINUTES };
  assert.equal(problemWithTask(atTheLimits), null);
  assert.ok(coachTakes(atTheLimits));

  const longName = { ...ESSAY, title: "x".repeat(LONGEST_TITLE + 1) };
  assert.equal(problemWithTask(longName), "Keep the name to 120 characters.");
  assert.ok(!coachTakes(longName));

  const longTask = { ...ESSAY, estimatedMinutes: LONGEST_TASK_MINUTES + 15 };
  assert.equal(
    problemWithTask(longTask),
    "A task can take at most 1,440 minutes, which is 24 hours. Enter longer work as several tasks.",
  );
  assert.ok(!coachTakes(longTask));
});

test("the form takes a minimum block exactly when the scheduler can plan it", () => {
  for (const estimatedMinutes of [15, 120, 135, 150, 165, 240, 270, 375]) {
    for (let minimumBlockMinutes = 15; minimumBlockMinutes <= estimatedMinutes; minimumBlockMinutes += 15) {
      const split = task("Thesis", estimatedMinutes, { splitting: { allowed: true, minimumBlockMinutes } });
      const { scheduledMinutes } = buildPlan(week([split])).metrics;
      assert.equal(
        problemWithTask(split) === null,
        scheduledMinutes === estimatedMinutes,
        `${estimatedMinutes} minutes in blocks of at least ${minimumBlockMinutes}: ${problemWithTask(split)}`,
      );
    }
  }
  assert.equal(
    problemWithTask(task("Thesis", 150, { splitting: { allowed: true, minimumBlockMinutes: 90 } })),
    "LoadLens splits a task into blocks of at most 120 minutes. This one needs a minimum block of 75 minutes or less to add up.",
  );
});
