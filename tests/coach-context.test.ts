import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCoachStateFingerprint,
  buildCourseCoachContext,
  buildWeeklyCoachContext,
  weeklyCoachItems,
  weeklyStateFingerprint,
} from "../lib/loadlens/coach-context.ts";
import {
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { planAsOf } from "../lib/loadlens/replan.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FixedEvent, FlexibleTask } from "../lib/loadlens/types.ts";
import {
  at,
  DECEMBER_WEEK,
  event,
  FRIDAY,
  MONDAY,
  THURSDAY,
  task,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";

const NOW = Date.parse("2026-12-23T21:07:20Z");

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
  const context = buildWeeklyCoachContext(state, NOW);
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
  const original = weeklyStateFingerprint(state);
  const reordered = weeklyStateFingerprint({
    ...state,
    fixedEvents: [...state.fixedEvents].reverse(),
    tasks: [...state.tasks].reverse(),
  });
  assert.equal(original, reordered);

  const renamed = weeklyStateFingerprint({
    ...state,
    tasks: state.tasks.map((task) => task.id === "groceries"
      ? { ...task, title: "Weekly groceries" }
      : task),
  });
  assert.notEqual(original, renamed);
  assert.doesNotThrow(() => assertCoachStateFingerprint(original, reordered));
  assert.throws(() => assertCoachStateFingerprint(original, renamed), /stale/i);
});

test("midweek, the Weekly facts cover what is still ahead, and the context says what time it is", () => {
  const input = week([
    task("essay", 120, { earliestStartAt: at(MONDAY, "18:00"), deadlineAt: at(MONDAY, "21:00") }),
    task("lab", 60, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "17:00") }),
  ], [
    event("fair", at(MONDAY, "08:00"), at(MONDAY, "17:00")),
    event("field trip", at(WEDNESDAY, "08:00"), at(WEDNESDAY, "15:30")),
    event("exam", at(THURSDAY, "09:00"), at(THURSDAY, "12:00")),
    event("clash", at(MONDAY, "09:00"), at(MONDAY, "10:00")),
  ]);
  const state = { ...input, plan: buildPlan(input) };
  const factsAt = (now: number) => {
    const { facts } = buildWeeklyCoachContext(state, now);
    return (id: string) => facts.find((fact) => fact.id === id)?.value;
  };

  const before = factsAt(Date.parse(at(MONDAY, "07:30")));
  assert.deepEqual([before("weekly.busiest-day"), before("weekly.busiest-day-minutes")], [["Monday"], 720]);
  assert.deepEqual([before("weekly.conflict-count"), before("weekly.feasibility")], [1, "infeasible"]);
  assert.equal(before("weekly.work-ahead"), undefined);

  // On Wednesday at 3:07 PM the field trip has 15 minutes left to count.
  const context = buildWeeklyCoachContext(state, NOW);
  const now = factsAt(NOW);
  const { metrics } = planAsOf(input, state.plan, NOW);
  assert.equal(context.currentTime, "2026-12-23T15:07:00-06:00");
  assert.deepEqual([now("weekly.busiest-day"), now("weekly.busiest-day-minutes")], [["Thursday"], 180]);
  assert.deepEqual([now("weekly.conflict-count"), now("weekly.feasibility")], [0, "feasible"]);
  assert.equal(now("weekly.breathing-room"), metrics.reservedMinutes);
  assert.ok(metrics.reservedMinutes < state.plan.metrics.reservedMinutes);
  assert.deepEqual([now("weekly.scheduled-minutes"), now("weekly.work-ahead")], [180, 60]);

  // What the week holds, and so whether a proposal is stale, does not depend on the time.
  const later = buildWeeklyCoachContext(state, NOW + 3 * 3_600_000);
  assert.deepEqual(context.items, weeklyCoachItems(state));
  assert.deepEqual(later.items, context.items);
  assert.equal(context.stateFingerprint, weeklyStateFingerprint(state));
  assert.equal(later.stateFingerprint, context.stateFingerprint);
});

test("the busiest day is every day that ties for it, and none in a week that holds only its meals", () => {
  const busiest = (fixedEvents: FixedEvent[], ...tasks: FlexibleTask[]) => {
    const input = week(tasks, withRoutines(fixedEvents, {}, DECEMBER_WEEK));
    const { facts } = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(at(MONDAY, "07:00")));
    return ["weekly.busiest-day", "weekly.busiest-day-minutes"].map((id) => facts.find((fact) => fact.id === id)?.value);
  };
  assert.deepEqual(busiest([]), [[], 0]);
  const shifts = [THURSDAY, MONDAY, FRIDAY].map((date) => event(`shift ${date}`, at(date, "15:00"), at(date, "17:00")));
  assert.deepEqual(busiest(shifts), [["Monday", "Thursday", "Friday"], 120]);
  assert.deepEqual(
    busiest(shifts, task("lab", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at(FRIDAY, "11:00") })),
    [["Friday"], 180],
  );
});

test("the Coach reads what puts a week at risk among its issues, and work at less liked hours not", () => {
  const early = task("early", 60, { deadlineAt: at(MONDAY, "09:00") });
  const late = task("late", 120, {
    deadlineAt: at(MONDAY, "10:00"), earliestStartAt: at(MONDAY, "09:00"), priority: "should",
  });
  const facts = (...tasks: Array<typeof early>) => {
    const input = week(tasks);
    const context = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(at(MONDAY, "07:00")));
    return ["weekly.feasibility", "weekly.issue-codes"].map((id) => context.facts.find((fact) => fact.id === id)?.value);
  };
  assert.deepEqual(facts(early), ["feasible", []]);
  assert.deepEqual(facts(early, late), ["at-risk", ["should-work-unscheduled"]]);
});

test("the demo week gives the Coach the same context at any time, without a current time", () => {
  const state = weeklyState();
  const context = buildWeeklyCoachContext(state, NOW);
  assert.deepEqual(context, buildWeeklyCoachContext(state, Date.parse("2026-09-14T06:00:00-05:00")));
  assert.equal("currentTime" in context, false);
  assert.equal(context.facts.some((fact) => fact.id === "weekly.work-ahead"), false);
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
  // Monday and Wednesday hold five hours each.
  assert.deepEqual(
    ["courses.busiest-day", "courses.busiest-day-minutes"].map((id) => context.facts.find((fact) => fact.id === id)?.value),
    [["Monday", "Wednesday"], 300],
  );
  assert.ok(context.facts.some((fact) => fact.id === "courses.conflict-count"));
});

test("the page can describe a week of any size, although the Coach reads only so much", () => {
  const input = week([], Array.from({ length: 300 }, (_, index) =>
    event(`event-${index}`, at(MONDAY, "09:00"), at(MONDAY, "09:15"))));
  const context = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, NOW);
  assert.equal(context.items.length, 300);
});
