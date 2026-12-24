import assert from "node:assert/strict";
import test from "node:test";
import { prepareClaudeSchedule } from "../lib/loadlens/claude-schedule.ts";
import { comparePlans } from "../lib/loadlens/plan-comparison.ts";
import type { AvailabilityWindow, FlexibleTask, SchedulingInput } from "../lib/loadlens/types.ts";
import { EXAMPLE_ANSWER, EXAMPLE_CONTEXT } from "../lib/server/claude-schedule-example.ts";

// A model copies an example's mistakes, so the one in the schedule prompt is a
// real request with an answer that LoadLens accepts.

const MONDAY = "2026-09-14";
const TUESDAY = "2026-09-15";

function at(date: string, hour: number) {
  return `${date}T${String(hour).padStart(2, "0")}:00:00-05:00`;
}

function freeHour(date: string, hour: number, preference: AvailabilityWindow["preference"]): AvailabilityWindow {
  return { id: `${preference}-${date}-${hour}`, startAt: at(date, hour), endAt: at(date, hour + 1), preference };
}

function task(id: string, title: string, estimatedMinutes: number, changes: Partial<FlexibleTask> = {}): FlexibleTask {
  return {
    id,
    title,
    earliestStartAt: at(MONDAY, 8),
    deadlineAt: at(TUESDAY, 21),
    estimatedMinutes,
    priority: "must",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
    ...changes,
  };
}

const daytime = [...[9, 11, 14, 16].map((hour) => [MONDAY, hour] as const), ...[10, 13].map((hour) => [TUESDAY, hour] as const)];

const INPUT: SchedulingInput = {
  fixedEvents: [],
  tasks: [
    task("example-essay", "Draft essay", 120, { splitting: { allowed: true, minimumBlockMinutes: 60 } }),
    task("example-quiz", "Complete quiz", 60, { deadlineAt: at(TUESDAY, 12) }),
    task("example-reading", "Read chapter 3", 60, { priority: "should" }),
  ],
  availability: [
    ...daytime.flatMap(([date, hour]) => [freeHour(date, hour, "allowed"), freeHour(date, hour, "preferred")]),
    freeHour(TUESDAY, 20, "allowed"),
  ],
  settings: {
    timezone: "America/Chicago",
    horizonStartAt: at(MONDAY, 8),
    horizonEndAt: at(TUESDAY, 22),
    capacityReservePercent: 20,
    defaultTravelBufferMinutes: 0,
    workRhythm: "flexible",
  },
};

test("the example in the schedule prompt is what LoadLens sends for its week", () => {
  const prepared = prepareClaudeSchedule(INPUT, { wishes: EXAMPLE_CONTEXT.wishes?.inWords });
  assert.ok(prepared.feasible);
  assert.deepEqual(prepared.context, EXAMPLE_CONTEXT);
});

test("LoadLens accepts the example's answer, which meets wishes that the local plan does not", () => {
  const prepared = prepareClaudeSchedule(INPUT, { wishes: EXAMPLE_CONTEXT.wishes?.inWords });
  assert.ok(prepared.feasible);
  const plan = prepared.validate(EXAMPLE_ANSWER);
  assert.deepEqual(
    comparePlans(INPUT, plan).wishes.map(({ localMinutes, minutes, reading }) => [reading, minutes, localMinutes]),
    [["At most 1h of work on Tuesday", 0, 60], ["Complete quiz between 12 PM and 5 PM", 0, 60]],
  );
  // It shows the one case in which a day may be busier than in the local plan.
  assert.ok(plan.metrics.peakDailyFlexibleMinutes > EXAMPLE_CONTEXT.loadBalance.maximumPeakMinutes);
  assert.throws(() => prepared.validate({ ...EXAMPLE_ANSWER, wishes: [] }), { reason: "balance" });
});
