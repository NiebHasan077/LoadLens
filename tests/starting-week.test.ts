import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario, isDemoWeek } from "../lib/loadlens/fixtures.ts";
import { isWeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { weekOf } from "../lib/loadlens/planner-week.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { currentWeek, demoWeek } from "../lib/loadlens/starting-week.ts";
import type { PlanningSettings } from "../lib/loadlens/types.ts";
import { knownTimeZone, weekDates } from "../lib/loadlens/zoned-time.ts";

function horizon({ settings }: { settings: PlanningSettings }) {
  return [settings.horizonStartAt, settings.horizonEndAt];
}

test("a new week is the whole current week in the student's time zone", () => {
  // Wednesday, December 23, 2026, 10:07 AM in Berlin.
  const week = currentWeek(Date.parse("2026-12-23T09:07:00Z"), "Europe/Berlin");
  assert.deepEqual(horizon(week), ["2026-12-21T08:00:00+01:00", "2026-12-27T21:00:00+01:00"]);
  assert.deepEqual(weekOf(week.settings), { dates: weekDates("2026-12-21"), timeZone: "Europe/Berlin" });
  // Late on Sunday in Chicago it is already Monday in Auckland.
  const now = Date.parse("2026-12-28T02:30:00Z");
  assert.equal(currentWeek(now, "America/Chicago").settings.horizonStartAt, "2026-12-21T08:00:00-06:00");
  assert.equal(currentWeek(now, "Pacific/Auckland").settings.horizonStartAt, "2026-12-28T08:00:00+13:00");
});

test("once Sunday's study hours are over, the next week starts", () => {
  const at = (time: string) => currentWeek(Date.parse(`2026-12-27T${time}:00-06:00`), "America/Chicago");
  assert.deepEqual(horizon(at("20:40")), ["2026-12-21T08:00:00-06:00", "2026-12-27T21:00:00-06:00"]);
  // The last quarter hour has begun, so none is left to plan.
  assert.deepEqual(horizon(at("20:46")), ["2026-12-28T08:00:00-06:00", "2027-01-03T21:00:00-06:00"]);
  assert.deepEqual(horizon(at("23:50")), ["2026-12-28T08:00:00-06:00", "2027-01-03T21:00:00-06:00"]);
});

test("a new week that crosses a clock change starts and ends at its local study hours", () => {
  const fall = currentWeek(Date.parse("2026-10-28T15:00:00Z"), "America/New_York");
  assert.deepEqual(horizon(fall), ["2026-10-26T08:00:00-04:00", "2026-11-01T21:00:00-05:00"]);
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

test("a new week's plan counts only the time that is left", () => {
  const available = (now: string) =>
    currentWeek(Date.parse(now), "America/Chicago").plan.metrics.availableMinutes / 60;
  // Study hours less the built-in meals: 13 hours on a weekday and 11.5 on a weekend day.
  assert.equal(available("2026-12-21T06:20:00-06:00"), 5 * 13 + 2 * 11.5);
  assert.equal(available("2026-12-26T21:30:00-06:00"), 11.5);
  assert.equal(available("2026-12-27T20:07:00-06:00"), 0.75);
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
  const nightOwl = { ...week.settings, workRhythm: "night-owl" };
  assert.ok(isDemoWeek(nightOwl));
});

test("a time zone that Intl does not know becomes UTC", () => {
  assert.equal(knownTimeZone("Asia/Kolkata"), "Asia/Kolkata");
  assert.equal(knownTimeZone("Etc/Unknown"), "UTC");
  assert.equal(knownTimeZone(undefined), "UTC");
});
