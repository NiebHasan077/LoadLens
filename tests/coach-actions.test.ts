import assert from "node:assert/strict";
import test from "node:test";
import {
  applyCourseCoachAction,
  applyWeeklyCoachAction,
  invertCoachAction,
  resolveCoachTarget,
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

function weeklyState() {
  const scenario = createDemoScenario();
  return {
    ...scenario,
    plan: buildPlan({
      fixedEvents: scenario.fixedEvents,
      tasks: scenario.tasks,
      availability: scenario.availability,
      settings: scenario.settings,
    }),
  };
}

function proposal(overrides: Partial<CoachProposalIntent>): CoachProposalIntent {
  return {
    type: "change_proposal",
    message: "Update one item.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: emptyCoachChanges(),
    ...overrides,
  } as CoachProposalIntent;
}

test("resolves only explicit, selected, or uniquely named targets", () => {
  const targets = [
    { id: "one", title: "Study", editable: true },
    { id: "two", title: "Study", editable: true },
    { id: "three", title: "Groceries", editable: true },
  ];
  assert.equal(resolveCoachTarget(targets, { targetId: "one" }).id, "one");
  assert.equal(resolveCoachTarget(targets, { selectedTargetId: "two" }).id, "two");
  assert.equal(resolveCoachTarget(targets, { requestedName: "groceries" }).id, "three");
  assert.throws(() => resolveCoachTarget(targets, { requestedName: "study" }), /ambiguous/i);
  assert.throws(() => resolveCoachTarget(targets, { requestedName: "unknown" }), /not found/i);
});

test("applies one Weekly task update immutably and its inverse restores state", () => {
  const state = weeklyState();
  const action = validateWeeklyCoachIntent(
    state,
    proposal({
      changes: {
        ...emptyCoachChanges(),
        title: "Weekly groceries",
        estimatedMinutes: 120,
        priority: "must",
      },
    }),
  );
  const next = applyWeeklyCoachAction(state, action);
  assert.equal(state.tasks.find((task) => task.id === "groceries")?.title, "Groceries");
  assert.equal(next.tasks.find((task) => task.id === "groceries")?.title, "Weekly groceries");
  assert.equal(next.tasks.find((task) => task.id === "groceries")?.estimatedMinutes, 120);

  const restored = applyWeeklyCoachAction(next, invertCoachAction(action));
  assert.deepEqual(restored.tasks, state.tasks);
});

test("rejects protected Weekly items and fields outside the item allowlist", () => {
  const state = weeklyState();
  assert.throws(() => validateWeeklyCoachIntent(
    state,
    proposal({ targetId: "algo-problem-set" }),
  ), /read-only/i);
  assert.throws(() => validateWeeklyCoachIntent(
    state,
    proposal({
      changes: { ...emptyCoachChanges(), startAt: "2026-09-18T10:00:00-05:00" },
    }),
  ), /not allowed/i);
});

test("creates one fixed event and deletes one Course commitment with undo", () => {
  const weekly = weeklyState();
  const createAction = validateWeeklyCoachIntent(
    weekly,
    proposal({
      operation: "create",
      itemKind: "fixed-event",
      targetId: null,
      changes: {
        ...emptyCoachChanges(),
        title: "Advisor check-in",
        startAt: "2026-09-18T10:00:00-05:00",
        endAt: "2026-09-18T10:30:00-05:00",
        category: "meeting",
        location: "online",
      },
    }),
    { newItemId: "coach-event-1" },
  );
  const withEvent = applyWeeklyCoachAction(weekly, createAction);
  assert.ok(withEvent.fixedEvents.some((event) => event.id === "coach-event-1"));
  const withoutEvent = applyWeeklyCoachAction(withEvent, invertCoachAction(createAction));
  assert.equal(withoutEvent.fixedEvents.some((event) => event.id === "coach-event-1"), false);

  const courseState = {
    selectedCourses: demoCourseSections.filter((course) =>
      defaultSelectedCourseIds.includes(course.id as (typeof defaultSelectedCourseIds)[number]),
    ),
    commitments: structuredClone(demoWeeklyCommitments),
  };
  const deleteAction = validateCourseCoachIntent(courseState, proposal({
    operation: "delete",
    itemKind: "weekly-commitment",
    targetId: "ta-hours",
  }));
  const deleted = applyCourseCoachAction(courseState, deleteAction);
  assert.equal(deleted.commitments.some((item) => item.id === "ta-hours"), false);
  const restoredCourse = applyCourseCoachAction(deleted, invertCoachAction(deleteAction));
  assert.deepEqual(restoredCourse.commitments, courseState.commitments);
});

test("Course Coach accepts personal commitments from 6 AM through late evening", () => {
  const courseState = {
    selectedCourses: demoCourseSections.filter((course) =>
      defaultSelectedCourseIds.includes(course.id as (typeof defaultSelectedCourseIds)[number]),
    ),
    commitments: structuredClone(demoWeeklyCommitments),
  };
  const changeTime = (startMinute: number, endMinute: number) =>
    validateCourseCoachIntent(courseState, proposal({
      itemKind: "weekly-commitment",
      targetId: "ta-hours",
      changes: { ...emptyCoachChanges(), startMinute, endMinute },
    }));

  assert.doesNotThrow(() => changeTime(6 * 60, 7 * 60));
  assert.doesNotThrow(() => changeTime(23 * 60, 23 * 60 + 59));
  assert.throws(() => changeTime(6 * 60 - 1, 7 * 60), /between 6 AM and midnight/i);
  assert.throws(() => changeTime(23 * 60, 24 * 60), /between 6 AM and midnight/i);
});
