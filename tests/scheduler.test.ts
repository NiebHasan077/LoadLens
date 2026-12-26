import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan, buildSlots, measurePlan, reserveConsumedMinutes } from "../lib/loadlens/scheduler.ts";
import { schedulingInputOf } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, FlexibleTask, Plan, SchedulingInput, WorkRhythm } from "../lib/loadlens/types.ts";
import { localMinuteOfDay, toZonedIso } from "../lib/loadlens/zoned-time.ts";
import { at, DECEMBER_WEEK, event, MONDAY, task, TUESDAY, week } from "./helpers/december-week.ts";
import { generatedWeek } from "./helpers/generated-week.ts";

function overlaps(startA: string, endA: string, startB: string, endB: string) {
  return Date.parse(startA) < Date.parse(endB) && Date.parse(startB) < Date.parse(endA);
}

function demoInput(): SchedulingInput {
  const scenario = createDemoScenario();
  return {
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  };
}

test("places generated work without overlapping fixed events or deadlines", () => {
  const input = demoInput();
  const plan = buildPlan(input);
  const tasks = new Map(input.tasks.map((task) => [task.id, task]));

  plan.blocks.forEach((block) => {
    input.fixedEvents.forEach((event) => {
      assert.equal(
        overlaps(block.startAt, block.endAt, event.startAt, event.endAt),
        false,
        `${block.id} overlaps ${event.id}`,
      );
    });
    assert.ok(Date.parse(block.endAt) <= Date.parse(tasks.get(block.taskId)!.deadlineAt));
  });
});

test("expands campus-day and everyday routines across the sample week", () => {
  const { fixedEvents } = demoInput();
  const byTitle = (title: string) =>
    fixedEvents.filter((event) => event.title === title);
  const inbound = byTitle("Commute to campus");
  const outbound = byTitle("Commute home");
  const lunches = byTitle("Lunch");

  assert.ok(inbound.length > 5, "long campus gaps should create separate visits");
  assert.equal(outbound.length, inbound.length);
  inbound.forEach((commute) => {
    assert.equal((Date.parse(commute.endAt) - Date.parse(commute.startAt)) / 60000, 30);
    assert.ok(
      fixedEvents.some(
        (event) =>
          event.location === "campus" &&
          Date.parse(event.startAt) === Date.parse(commute.endAt),
      ),
      `${commute.id} should end when a campus session starts`,
    );
  });
  outbound.forEach((commute) => {
    assert.equal((Date.parse(commute.endAt) - Date.parse(commute.startAt)) / 60000, 30);
    assert.ok(
      fixedEvents.some(
        (event) =>
          event.location === "campus" &&
          Date.parse(event.endAt) === Date.parse(commute.startAt),
      ),
      `${commute.id} should begin when a campus session ends`,
    );
  });
  assert.equal(lunches.length, 5);
  lunches.forEach((lunch) => {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(lunch.startAt));
    const value = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((part) => part.type === type)?.value ?? 0);
    const startMinute = value("hour") * 60 + value("minute");
    assert.ok(startMinute >= 11 * 60 + 30 && startMinute <= 13 * 60 + 30);
  });
  assert.equal(byTitle("Dinner").length, 7);
});

test("marks a plan infeasible when must-do work cannot fit", () => {
  const input = demoInput();
  const impossible: FlexibleTask = {
    id: "impossible",
    title: "Impossible deadline",
    earliestStartAt: "2026-09-14T08:00:00-05:00",
    deadlineAt: "2026-09-14T09:00:00-05:00",
    estimatedMinutes: 240,
    priority: "must",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
  };

  const plan = buildPlan({ ...input, tasks: [impossible] });
  assert.equal(plan.feasibility, "infeasible");
  assert.equal(plan.metrics.unscheduledMustMinutes, 240);
  assert.ok(plan.issues.some((issue) => issue.code === "must-work-unscheduled"));
});

test("marks unscheduled should-do work at risk rather than infeasible", () => {
  const input = demoInput();
  const shouldTask: FlexibleTask = {
    id: "large-should",
    title: "Large should task",
    earliestStartAt: "2026-09-14T08:00:00-05:00",
    deadlineAt: "2026-09-14T09:00:00-05:00",
    estimatedMinutes: 240,
    priority: "should",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
  };

  const plan = buildPlan({ ...input, tasks: [shouldTask] });
  assert.equal(plan.feasibility, "at-risk");
  assert.equal(plan.metrics.unscheduledMustMinutes, 0);
  assert.equal(plan.metrics.unscheduledShouldMinutes, 240);
});

test("work at less liked hours is a note, and the week still fits", () => {
  // Monday's study hours begin at 8 AM, and the preferred ones at 9 AM.
  const input = week([task("lab", 60, { deadlineAt: at(MONDAY, "09:00") })]);
  const plan = buildPlan(input);
  assert.equal(plan.feasibility, "feasible");
  assert.equal(plan.metrics.softPreferenceViolations, 1);
  assert.deepEqual(plan.issues, [
    { code: "soft-preference-violated", severity: "info", relatedIds: ["lab-block-1"] },
  ]);
});

test("a free preferred hour wins against one outside, whatever the block and the day", () => {
  const local = (time: string) => toZonedIso(Date.parse(time), DECEMBER_WEEK.timeZone).slice(5, 16);
  const hoursOf = (tasks: FlexibleTask[], events: FixedEvent[]) =>
    buildPlan(week(tasks, events)).blocks.map(({ endAt, startAt }) => [local(startAt), local(endAt)]);
  // One hour is free before the class at 9, and two after it.
  const lab = task("lab", 120, { deadlineAt: at(MONDAY, "21:00") });
  assert.deepEqual(hoursOf([lab], [event("class", at(MONDAY, "09:00"), at(MONDAY, "10:00"))]), [["12-21T10:00", "12-21T12:00"]]);
  // Monday has nothing yet, but only its early and late hours are free. Tuesday has the lab already.
  const reading = task("reading", 60, { deadlineAt: at(TUESDAY, "22:00") });
  const tuesdayLab = { ...lab, earliestStartAt: at(TUESDAY, "08:00"), deadlineAt: at(TUESDAY, "21:00") };
  assert.deepEqual(hoursOf([tuesdayLab, reading], [event("trip", at(MONDAY, "09:00"), at(MONDAY, "20:00"))]), [
    ["12-22T09:00", "12-22T11:00"], ["12-22T11:00", "12-22T12:00"],
  ]);
});

test("a week is at risk only when it uses the reserve or leaves out should-do work", () => {
  const seen = { "at-risk": 0, feasible: 0, infeasible: 0 };
  let notes = 0;
  for (let seed = 0; seed < 400; seed += 1) {
    const plan = buildPlan(generatedWeek(seed));
    const { metrics, issues, feasibility } = plan;
    const isBroken = metrics.unscheduledMustMinutes > 0 || issues.some(({ code }) => code === "fixed-event-overlap");
    const mayNotFit = metrics.unscheduledShouldMinutes > 0 || reserveConsumedMinutes(plan) > 0;
    assert.equal(feasibility, isBroken ? "infeasible" : mayNotFit ? "at-risk" : "feasible", `seed ${seed}`);
    seen[feasibility] += 1;
    if (feasibility === "feasible" && metrics.softPreferenceViolations + metrics.workRhythmViolations > 0) notes += 1;
  }
  assert.ok(Math.min(...Object.values(seen), notes) >= 10, JSON.stringify({ ...seen, notes }));
});

test("the hours of the chosen rhythm are as good as any other preferred hour", () => {
  // Both days leave time from 8 to 11 AM, from 4 to 6 PM, and from 8 to 10 PM.
  const busy = [MONDAY, TUESDAY].flatMap((date) => [
    event(`shift-${date}`, at(date, "11:00"), at(date, "16:00")),
    event(`practice-${date}`, at(date, "18:00"), at(date, "20:00")),
  ]);
  const lab = task("lab", 120, { deadlineAt: at(TUESDAY, "22:00"), splitting: { allowed: false } });
  const planned = (workRhythm: WorkRhythm) => {
    const { fixedEvents: coreFixedEvents, settings, tasks } = week([lab], busy);
    const noMeals = Object.fromEntries(
      [MONDAY, TUESDAY].flatMap((date) => [[`routine-lunch-${date}`, null], [`routine-dinner-${date}`, null]]),
    );
    const plan = buildPlan(schedulingInputOf({
      coreFixedEvents, routineExceptions: noMeals, settings: { ...settings, workRhythm }, tasks,
    }));
    const [{ startAt }] = plan.blocks;
    return [localMinuteOfDay(startAt, settings.timezone) / 60, plan.metrics.softPreferenceViolations];
  };
  assert.deepEqual(planned("early-bird"), [8, 0]);
  assert.deepEqual(planned("flexible"), [9, 0]);
  assert.deepEqual(planned("night-owl"), [20, 0]);
});

/** What a plan leaves out and what it takes from the reserve, the worst first. */
const shortfall = (plan: Plan) =>
  [plan.metrics.unscheduledMustMinutes, plan.metrics.unscheduledShouldMinutes, reserveConsumedMinutes(plan)];

test("a rhythm never costs the student work that fits without it", () => {
  // In the evenings alone, a night owl's sample week has no room for all of the exam study.
  const demo = createDemoScenario();
  const inRhythm = (workRhythm: WorkRhythm) =>
    buildPlan(schedulingInputOf({ ...demo, routineExceptions: {}, settings: { ...demo.settings, workRhythm } }));
  for (const plan of [inRhythm("early-bird"), inRhythm("night-owl")]) {
    assert.deepEqual([plan.feasibility, plan.unscheduled], ["feasible", []]);
  }

  // Work in the evening takes the only time for the lab, and work in the morning that for the reading.
  const input = week([
    task("essay", 120, { deadlineAt: at(MONDAY, "21:00"), splitting: { allowed: false } }),
    task("lab", 120, {
      earliestStartAt: at(MONDAY, "19:00"), deadlineAt: at(MONDAY, "21:15"), splitting: { allowed: false },
    }),
    task("reading", 120, {
      earliestStartAt: at(MONDAY, "09:00"), deadlineAt: at(MONDAY, "11:00"), priority: "should",
    }),
  ], [event("shift", at(MONDAY, "11:00"), at(MONDAY, "19:00"))]);
  const essayFirst = buildPlan({ ...input, settings: { ...input.settings, workRhythm: "night-owl" } });
  assert.deepEqual(shortfall(essayFirst), [0, 120, 0], "must-do work goes before should-do work");

  let followed = 0;
  // In week 2980 the rhythm only needs more of the reserve.
  for (const seed of [...Array(100).keys(), 2980]) {
    const input = generatedWeek(seed);
    const flexible = buildPlan({ ...input, settings: { ...input.settings, workRhythm: "flexible" } });
    for (const workRhythm of ["early-bird", "night-owl"] as const) {
      const plan = buildPlan({ ...input, settings: { ...input.settings, workRhythm } });
      const [mine, other] = [shortfall(plan), shortfall(flexible)];
      const first = mine.findIndex((minutes, index) => minutes !== other[index]);
      assert.ok(first < 0 || mine[first] < other[first], `seed ${seed}, ${workRhythm}: ${mine} instead of ${other}`);
      if (plan.metrics.workRhythmViolations < measurePlan(
        { ...input, settings: { ...input.settings, workRhythm } }, flexible,
      ).metrics.workRhythmViolations) followed += 1;
    }
  }
  assert.ok(followed >= 50, `only ${followed} plans follow the rhythm more than a flexible one`);
});

test("the preferred hours never cost the student work that fits without them", () => {
  // The call is placed first and would like 9 AM too, but the lab has no other time.
  const due = { deadlineAt: at(MONDAY, "10:00") };
  const morning = buildPlan(week([task("call", 60, due), task("lab", 60, { ...due, earliestStartAt: at(MONDAY, "09:00") })]));
  assert.deepEqual(
    [morning.feasibility, ...morning.blocks.map(({ startAt, taskId }) => [taskId, Date.parse(startAt)])],
    ["feasible", ["call", Date.parse(at(MONDAY, "08:00"))], ["lab", Date.parse(at(MONDAY, "09:00"))]],
  );

  const HOUR = 3_600_000;
  let followed = 0;
  let gaveWay = 0;
  for (let seed = 0; seed < 100; seed += 1) {
    const generated = generatedWeek(seed);
    const withoutHours = { ...generated, availability: generated.availability.map((hours) => ({ ...hours, preference: "allowed" as const })) };
    const input = {
      ...withoutHours,
      availability: withoutHours.availability.flatMap((hours) => [hours, {
        ...hours,
        id: `${hours.id}-preferred`,
        startAt: new Date(Date.parse(hours.startAt) + 2 * HOUR).toISOString(),
        endAt: new Date(Date.parse(hours.endAt) - 2 * HOUR).toISOString(),
        preference: "preferred" as const,
      }]),
    };
    const [plan, other] = [buildPlan(input), buildPlan(withoutHours)];
    const [mine, theirs] = [shortfall(plan), shortfall(other)];
    const first = mine.findIndex((minutes, index) => minutes !== theirs[index]);
    assert.ok(first < 0 || mine[first] < theirs[first], `seed ${seed}: ${mine} instead of ${theirs}`);
    const outside = measurePlan(input, other).metrics.softPreferenceViolations;
    if (plan.metrics.softPreferenceViolations < outside) followed += 1;
    if (plan.feasibility !== "feasible" && plan.blocks.length > 0) gaveWay += 1;
  }
  assert.ok(followed >= 30, `only ${followed} plans have fewer blocks outside the preferred hours`);
  assert.ok(gaveWay > 0);
});

test("a week that does not fit either way still follows the rhythm", () => {
  const input = week([
    task("thesis", 1_200, { deadlineAt: at(MONDAY, "22:00") }),
    task("reading", 60, { earliestStartAt: at(TUESDAY, "08:00"), deadlineAt: at(TUESDAY, "22:00") }),
  ]);
  const readingAt = (workRhythm: WorkRhythm) => {
    const settings = { ...input.settings, workRhythm };
    const plan = buildPlan({ ...input, settings });
    assert.equal(plan.feasibility, "infeasible");
    return localMinuteOfDay(plan.blocks.find(({ taskId }) => taskId === "reading")!.startAt, settings.timezone) / 60;
  };
  assert.deepEqual([readingAt("flexible"), readingAt("night-owl")], [9, 17.5]);
});

test("rejects imported work without a confirmed duration", () => {
  const input = demoInput();
  input.tasks[0].estimateConfirmed = false;
  assert.throws(() => buildPlan(input), /requires a confirmed estimate/);
});

test("returns the same placement for identical input", () => {
  const first = buildPlan(demoInput());
  const second = buildPlan(demoInput());
  assert.deepEqual(first.blocks, second.blocks);
  assert.equal(first.feasibility, second.feasibility);
  assert.equal(first.inputFingerprint, second.inputFingerprint);
});

test("makes no date formatter for each quarter hour, which took most of the planning time", (t) => {
  buildPlan(demoInput());
  const formatters = t.mock.method(Intl, "DateTimeFormat");
  buildPlan(demoInput());
  assert.equal(formatters.mock.callCount(), 0);
});

test("reads the time of an event once, and not again for each quarter hour of the week", (t) => {
  const input = demoInput();
  const reads = t.mock.method(Date, "parse");
  const { slots } = buildSlots(input);
  assert.ok(slots.length > 300);
  assert.ok(reads.mock.callCount() < slots.length, `${reads.mock.callCount()} times`);
});

test("spreads demo flexible work across the eligible week", () => {
  const plan = buildPlan(demoInput());

  assert.equal(plan.metrics.activeFlexibleDays, 7);
  assert.ok(plan.metrics.peakDailyFlexibleMinutes <= 240);
  assert.ok(plan.metrics.dailyFlexibleLoadSpreadMinutes <= 150);
});

test("moves flexible work earlier or later to match the selected work rhythm", () => {
  const scenario = createDemoScenario();
  const availability = ["2026-09-14", "2026-09-15"].flatMap((date) => [
    {
      id: `allowed-${date}`,
      startAt: `${date}T06:00:00-05:00`,
      endAt: `${date}T23:00:00-05:00`,
      preference: "allowed" as const,
    },
    {
      id: `preferred-${date}`,
      startAt: `${date}T06:00:00-05:00`,
      endAt: `${date}T23:00:00-05:00`,
      preference: "preferred" as const,
    },
  ]);
  const tasks: FlexibleTask[] = ["rhythm-a", "rhythm-b"].map((id) => ({
    id,
    title: id,
    earliestStartAt: "2026-09-14T06:00:00-05:00",
    deadlineAt: "2026-09-15T23:00:00-05:00",
    estimatedMinutes: 60,
    priority: "must",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
  }));
  const baseInput: SchedulingInput = {
    fixedEvents: [],
    tasks,
    availability,
    settings: {
      ...scenario.settings,
      horizonStartAt: "2026-09-14T06:00:00-05:00",
      horizonEndAt: "2026-09-15T23:00:00-05:00",
      capacityReservePercent: 0,
    },
  };
  const earlyPlan = buildPlan({
    ...baseInput,
    settings: { ...baseInput.settings, workRhythm: "early-bird" },
  });
  const latePlan = buildPlan({
    ...baseInput,
    settings: { ...baseInput.settings, workRhythm: "night-owl" },
  });
  const localHour = (value: string) =>
    Number(
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Chicago",
        hour: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(new Date(value))
        .find((part) => part.type === "hour")?.value ?? 0,
    );

  assert.ok(earlyPlan.blocks.every((block) => localHour(block.startAt) < 12));
  assert.ok(latePlan.blocks.every((block) => localHour(block.startAt) >= 17));
  assert.equal(earlyPlan.metrics.dailyFlexibleLoadSpreadMinutes, 0);
  assert.equal(latePlan.metrics.dailyFlexibleLoadSpreadMinutes, 0);
});

test("never strands a splittable task with an invalid final block", () => {
  const input = demoInput();
  const task: FlexibleTask = {
    id: "split-regression",
    title: "Split regression",
    earliestStartAt: "2026-09-14T08:00:00-05:00",
    deadlineAt: "2026-09-17T09:30:00-05:00",
    estimatedMinutes: 360,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 90 },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
  };

  const plan = buildPlan({ ...input, tasks: [task] });
  const blocks = plan.blocks.filter((block) => block.taskId === task.id);
  const scheduledMinutes = blocks.reduce(
    (total, block) =>
      total + (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60000,
    0,
  );

  assert.equal(plan.unscheduled.length, 0);
  assert.equal(scheduledMinutes, task.estimatedMinutes);
  assert.ok(
    blocks.every(
      (block) =>
        (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60000 >= 90,
    ),
  );
});
