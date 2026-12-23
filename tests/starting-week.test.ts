import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { isWeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { studyHours, weekOf } from "../lib/loadlens/planner-week.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { currentWeek, demoWeek, isDemoWeek } from "../lib/loadlens/starting-week.ts";
import type { FlexibleTask, PlanningSettings } from "../lib/loadlens/types.ts";
import { knownTimeZone, weekDates } from "../lib/loadlens/zoned-time.ts";

function horizon({ settings }: { settings: PlanningSettings }) {
  return [settings.horizonStartAt, settings.horizonEndAt];
}

test("a new week starts at the next quarter hour of the current week in the student's time zone", () => {
  // Wednesday, December 23, 2026, 10:07 AM in Berlin.
  const week = currentWeek(Date.parse("2026-12-23T09:07:00Z"), "Europe/Berlin");
  assert.deepEqual(horizon(week), ["2026-12-23T10:15:00+01:00", "2026-12-27T21:00:00+01:00"]);
  assert.deepEqual(weekOf(week.settings), { dates: weekDates("2026-12-21"), timeZone: "Europe/Berlin" });
  // At a quarter hour, that quarter hour can still be planned.
  const onTheDot = currentWeek(Date.parse("2026-12-23T09:15:00Z"), "Europe/Berlin");
  assert.equal(onTheDot.settings.horizonStartAt, "2026-12-23T10:15:00+01:00");
  // The same moment is already Thursday in Auckland.
  const auckland = currentWeek(Date.parse("2026-12-23T11:30:00Z"), "Pacific/Auckland");
  assert.equal(auckland.settings.horizonStartAt, "2026-12-24T00:30:00+13:00");
});

test("before Monday's first study hour the whole week is ahead", () => {
  const week = currentWeek(Date.parse("2026-12-21T06:20:00Z"), "America/Chicago"); // Monday, 12:20 AM
  assert.deepEqual(horizon(week), ["2026-12-21T08:00:00-06:00", "2026-12-27T21:00:00-06:00"]);
});

test("once Sunday's study hours are over, the next week starts", () => {
  const at = (time: string) => currentWeek(Date.parse(`2026-12-27T${time}:00-06:00`), "America/Chicago");
  assert.deepEqual(horizon(at("20:40")), ["2026-12-27T20:45:00-06:00", "2026-12-27T21:00:00-06:00"]);
  // The last quarter hour has begun, so none is left to plan.
  assert.deepEqual(horizon(at("20:46")), ["2026-12-28T08:00:00-06:00", "2027-01-03T21:00:00-06:00"]);
  assert.deepEqual(horizon(at("23:50")), ["2026-12-28T08:00:00-06:00", "2027-01-03T21:00:00-06:00"]);
});

test("a new week that crosses a clock change ends at the same local time", () => {
  const fall = currentWeek(Date.parse("2026-10-28T15:00:00Z"), "America/New_York");
  assert.deepEqual(horizon(fall), ["2026-10-28T11:00:00-04:00", "2026-11-01T21:00:00-05:00"]);
  const spring = currentWeek(Date.parse("2027-03-15T02:00:00Z"), "America/New_York"); // Sunday, 10 PM
  assert.deepEqual(horizon(spring), ["2027-03-15T08:00:00-04:00", "2027-03-21T21:00:00-04:00"]);
});

test("a new week is empty and can be saved", () => {
  const week = currentWeek(Date.parse("2026-12-23T16:07:00Z"), "America/Chicago");
  assert.ok(isWeeklyPlannerSnapshot(week));
  assert.deepEqual([week.tasks, week.drafts, week.coreFixedEvents, week.plan.blocks], [[], [], [], []]);
  assert.equal(week.plan.feasibility, "feasible");
  assert.equal(week.acceptedPlan, null);
  assert.equal(isDemoWeek(week.settings), false);
});

test("in a new week nothing is planned before it starts", () => {
  const { settings } = currentWeek(Date.parse("2026-12-23T16:07:00Z"), "America/Chicago");
  const week = weekOf(settings);
  // The student leaves the earliest start at Monday morning.
  const report: FlexibleTask = {
    id: "manual-1",
    title: "Lab report",
    earliestStartAt: "2026-12-21T08:00:00-06:00",
    deadlineAt: "2026-12-24T22:00:00-06:00",
    estimatedMinutes: 480,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 60 },
    source: { kind: "manual", label: "Student entered" },
    estimateConfirmed: true,
  };
  const plan = buildPlan({
    fixedEvents: withRoutines([], {}, week),
    tasks: [report],
    availability: studyHours(week),
    settings,
  });
  assert.equal(plan.metrics.scheduledMinutes, 480);
  const start = Date.parse("2026-12-23T10:15:00-06:00");
  assert.ok(plan.blocks.every((block) => Date.parse(block.startAt) >= start), JSON.stringify(plan.blocks));
});

test("the demo week is the sample scenario with its plan", () => {
  const scenario = createDemoScenario();
  const week = demoWeek();
  assert.ok(isWeeklyPlannerSnapshot(week));
  assert.ok(isDemoWeek(week.settings));
  assert.deepEqual(week.settings, scenario.settings);
  assert.deepEqual(week.coreFixedEvents, scenario.coreFixedEvents);
  assert.deepEqual(week.tasks, scenario.tasks);
  assert.deepEqual(week.drafts, scenario.drafts);
  assert.deepEqual(week.plan, buildPlan({
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  }));
  // Another rhythm does not make it another week.
  assert.ok(isDemoWeek({ ...week.settings, workRhythm: "night-owl" }));
});

test("a time zone that Intl does not know becomes UTC", () => {
  assert.equal(knownTimeZone("Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(knownTimeZone("Etc/Unknown"), "UTC");
  assert.equal(knownTimeZone(undefined), "UTC");
});
