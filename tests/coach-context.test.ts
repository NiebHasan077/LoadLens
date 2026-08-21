import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCoachStateFingerprint,
  buildCourseCoachContext,
  buildWeeklyCoachContext,
} from "../lib/loadlens/coach-context.ts";
import {
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";

function weeklyState() {
  const scenario = createDemoScenario();
  const plan = buildPlan({
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  });
  return { ...scenario, plan };
}

test("builds a minimized Weekly context with deterministic editability", () => {
  const state = weeklyState();
  const context = buildWeeklyCoachContext(state);
  assert.equal(context.planner, "weekly");
  assert.equal(context.items.find((item) => item.id === "groceries")?.editable, true);
  assert.equal(context.items.find((item) => item.id === "algo-problem-set")?.editable, false);
  assert.equal(context.items.find((item) => item.id === "ds-mon")?.editable, false);
  assert.equal(context.items.find((item) => item.id === "study-group")?.editable, true);
  assert.ok(context.items.some((item) => item.kind === "scheduled-block"));
  assert.ok(context.facts.some((fact) => fact.id === "weekly.breathing-room"));
  const serialized = JSON.stringify(context);
  assert.doesNotMatch(serialized, /api[_-]?key|ownerId|databaseUrl/i);
});

test("Weekly context fingerprint is stable for order and changes for editable data", () => {
  const state = weeklyState();
  const original = buildWeeklyCoachContext(state);
  const reordered = buildWeeklyCoachContext({
    ...state,
    fixedEvents: [...state.fixedEvents].reverse(),
    tasks: [...state.tasks].reverse(),
  });
  assert.equal(original.stateFingerprint, reordered.stateFingerprint);

  const renamed = buildWeeklyCoachContext({
    ...state,
    tasks: state.tasks.map((task) => task.id === "groceries"
      ? { ...task, title: "Weekly groceries" }
      : task),
  });
  assert.notEqual(original.stateFingerprint, renamed.stateFingerprint);
  assert.doesNotThrow(() => assertCoachStateFingerprint(
    original.stateFingerprint,
    reordered.stateFingerprint,
  ));
  assert.throws(() => assertCoachStateFingerprint(
    original.stateFingerprint,
    renamed.stateFingerprint,
  ), /stale/i);
});

test("builds a Course context with read-only sections and editable commitments", () => {
  const selectedCourses = demoCourseSections.filter((course) =>
    defaultSelectedCourseIds.includes(course.id as (typeof defaultSelectedCourseIds)[number]),
  );
  const context = buildCourseCoachContext({
    selectedCourses,
    commitments: demoWeeklyCommitments,
  });
  assert.equal(context.planner, "courses");
  assert.ok(context.items.filter((item) => item.kind === "course-section").every((item) => !item.editable));
  assert.ok(context.items.filter((item) => item.kind === "weekly-commitment").every((item) => item.editable));
  assert.ok(context.facts.some((fact) => fact.id === "courses.busiest-day"));
  assert.ok(context.facts.some((fact) => fact.id === "courses.conflict-count"));
});

test("rejects an oversized active-planner context", () => {
  const commitments = Array.from({ length: 251 }, (_, index) => ({
    id: `commitment-${index}`,
    title: `Commitment ${index}`,
    meetings: [{ day: 0 as const, startMinute: 480, endMinute: 495 }],
    effort: "light" as const,
    source: "student" as const,
  }));
  assert.throws(() => buildCourseCoachContext({
    selectedCourses: [],
    commitments,
  }), /250-item limit/i);
});
