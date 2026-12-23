import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, SchedulingInput } from "../lib/loadlens/types.ts";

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
