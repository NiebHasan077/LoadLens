import assert from "node:assert/strict";
import test from "node:test";
import {
  compareCourseCoachImpact,
  compareWeeklyCoachImpact,
} from "../lib/loadlens/coach-impact.ts";
import {
  validateCourseCoachIntent,
  validateWeeklyCoachIntent,
} from "../lib/loadlens/coach-actions.ts";
import { emptyCoachChanges, type CoachProposalIntent } from "../lib/loadlens/coach-contracts.ts";
import {
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask } from "../lib/loadlens/types.ts";
import { at, FRIDAY, task, WEDNESDAY, week } from "./helpers/december-week.ts";

function proposal(overrides: Partial<CoachProposalIntent>): CoachProposalIntent {
  return {
    type: "change_proposal",
    message: "Change one item.",
    operation: "delete",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: emptyCoachChanges(),
    ...overrides,
  } as CoachProposalIntent;
}

test("recomputes Weekly plan metrics after a validated one-item action", () => {
  const scenario = createDemoScenario();
  const state = {
    ...scenario,
    plan: buildPlan({
      fixedEvents: scenario.fixedEvents,
      tasks: scenario.tasks,
      availability: scenario.availability,
      settings: scenario.settings,
    }),
  };
  const action = validateWeeklyCoachIntent(state, proposal({}));
  const impact = compareWeeklyCoachImpact(state, action, Date.now());
  assert.equal(impact.afterPlan.metrics.scheduledMinutes, impact.beforePlan.metrics.scheduledMinutes - 90);
  assert.ok(impact.metrics.some((metric) => metric.id === "weekly.scheduled-minutes"));
  assert.ok(impact.metrics.some((metric) => metric.id === "weekly.balance-gap"));
});

test("midweek, a change that moves nothing shows no impact", () => {
  // The lab fits only on Friday afternoon, so a new title cannot move it.
  const lab = task("lab", 120, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "17:00") });
  const input = week([lab]);
  const state = { ...input, plan: buildPlan(input) };
  const action = validateWeeklyCoachIntent(state, proposal({
    operation: "update",
    targetId: "lab",
    changes: { ...emptyCoachChanges(), title: "Physics lab" },
  }));
  const impact = compareWeeklyCoachImpact(state, action, Date.parse(at(WEDNESDAY, "15:07")));
  assert.ok(impact.afterPlan.metrics.reservedMinutes < state.plan.metrics.reservedMinutes);
  for (const metric of impact.metrics) assert.equal(metric.before, metric.after, metric.id);
});

test("the verdict on a change is the planner's, which knows what waits for an estimate", () => {
  const quiz = { id: "quiz", title: "Quiz", deadlineAt: at(FRIDAY, "17:00") };
  const verdicts = (tasks: FlexibleTask[], waitingDeadlines: Array<typeof quiz>) => {
    const input = week(tasks);
    const state = { ...input, plan: buildPlan(input), waitingDeadlines };
    const after = task("reading", 60);
    const [verdict] = compareWeeklyCoachImpact(state, {
      planner: "weekly", itemKind: "flexible-task", operation: "create", targetId: after.id, originalIndex: null, before: null, after,
    }, Date.parse(at(WEDNESDAY, "15:07"))).metrics;
    return [verdict.id, verdict.before, verdict.after];
  };
  assert.deepEqual(verdicts([], []), ["weekly.feasibility", "not-known-yet", "feasible"]);
  assert.deepEqual(verdicts([], [quiz]), ["weekly.feasibility", "not-known-yet", "feasible-so-far"]);
  assert.deepEqual(verdicts([task("essay", 60)], [quiz]), ["weekly.feasibility", "feasible-so-far", "feasible-so-far"]);
});

test("recomputes Course conflicts and daily load after a commitment creation", () => {
  const state = {
    selectedCourses: demoCourseSections.filter((course) =>
      defaultSelectedCourseIds.includes(course.id as (typeof defaultSelectedCourseIds)[number]),
    ),
    commitments: structuredClone(demoWeeklyCommitments),
  };
  const action = validateCourseCoachIntent(
    state,
    proposal({
      operation: "create",
      itemKind: "weekly-commitment",
      targetId: null,
      changes: {
        ...emptyCoachChanges(),
        title: "Morning study group",
        days: [0],
        startMinute: 540,
        endMinute: 600,
        effort: "moderate",
      },
    }),
    { newItemId: "coach-commitment-1" },
  );
  const impact = compareCourseCoachImpact(state, action);
  assert.equal(impact.beforeAnalysis.conflicts.length, 0);
  assert.equal(impact.afterAnalysis.conflicts.length, 1);
  assert.ok(impact.metrics.some((metric) => metric.id === "courses.conflict-count"));
});
