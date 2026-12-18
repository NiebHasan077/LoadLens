import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  buildClaudePlanningContext,
  prepareClaudeSchedule,
  validateClaudeSchedule,
} from "../lib/loadlens/claude-schedule.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan, schedulerRunCount } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, SchedulingInput } from "../lib/loadlens/types.ts";

function demoInput(): SchedulingInput {
  const scenario = createDemoScenario();
  return {
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  };
}

function validCandidate(input: SchedulingInput) {
  const baseline = buildPlan(input);
  const context = buildClaudePlanningContext(input);
  const unusedBlocks = [...baseline.blocks];
  const placements = Object.fromEntries(
    context.tasks.flatMap((task) =>
      task.requiredBlocks.map((requiredBlock) => {
        const matchingIndex = unusedBlocks.findIndex(
          (block) =>
            block.taskId === task.id &&
            (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000 ===
              requiredBlock.durationMinutes,
        );
        assert.notEqual(matchingIndex, -1);
        const [matchingBlock] = unusedBlocks.splice(matchingIndex, 1);
        return [requiredBlock.id, { startAt: matchingBlock.startAt }];
      }),
    ),
  );
  return {
    placements,
    headline: "Required work fits while capacity stays protected",
    summary: "The generated schedule places required work before its deadlines and preserves the available capacity reserve.",
    whyThisPlan: [
      "Required priorities are placed before their deadlines.",
      "Preferred work windows protect capacity and reduce avoidable pressure.",
    ],
    tradeoffs: ["Some optional work remains later in the planning horizon."],
    nextStep: "Review the proposed blocks before accepting this schedule.",
  };
}

test("builds a minimized Claude planning context with exact targets", () => {
  const input = demoInput();
  const context = buildClaudePlanningContext(input);
  const baseline = buildPlan(input);
  const scheduledByTask = new Map<string, number>();
  baseline.blocks.forEach((block) => {
    const minutes = (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60000;
    scheduledByTask.set(block.taskId, (scheduledByTask.get(block.taskId) ?? 0) + minutes);
  });

  assert.ok(context.freeWindows.length > 0);
  assert.deepEqual(context.previousPlanBlocks, []);
  assert.equal(context.tasks.length, input.tasks.length);
  context.tasks.forEach((task) => {
    assert.equal(task.targetScheduledMinutes, scheduledByTask.get(task.id) ?? 0);
    assert.equal(
      task.requiredBlocks.reduce(
        (total, block) => total + block.durationMinutes,
        0,
      ),
      task.targetScheduledMinutes,
    );
    task.requiredBlocks.forEach((block) => {
      assert.ok(block.candidateStartAts.length > 0);
      assert.ok(
        block.preferredCandidateStartAts.every((startAt) =>
          block.candidateStartAts.includes(startAt)
        ),
      );
    });
  });
});

test("accepts a Claude schedule only after deterministic validation", () => {
  const input = demoInput();
  const result = validateClaudeSchedule(input, validCandidate(input));

  assert.equal(result.quality.valid, true);
  assert.equal(result.plan.status, "proposed");
  assert.match(result.plan.id, /^claude-proposal-/);
  assert.equal(result.plan.metrics.scheduledMinutes, buildPlan(input).metrics.scheduledMinutes);
  assert.equal(result.explanation.whyThisPlan.length, 2);
});

test("does not let Claude narrate an incomplete must-do schedule as complete", () => {
  const input = demoInput();
  const impossible: FlexibleTask = {
    id: "impossible-claude-task",
    title: "Impossible Claude task",
    earliestStartAt: "2026-09-14T08:00:00-05:00",
    deadlineAt: "2026-09-14T09:00:00-05:00",
    estimatedMinutes: 240,
    priority: "must",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
  };
  const impossibleInput = { ...input, tasks: [impossible] };

  assert.equal(buildPlan(impossibleInput).feasibility, "infeasible");
  assert.throws(
    () => validateClaudeSchedule(impossibleInput, {}),
    /must-do work remains unscheduled/,
  );
});

test("rejects a generated schedule with incomplete task coverage", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  delete candidate.placements[Object.keys(candidate.placements)[0]];

  assert.throws(
    () => validateClaudeSchedule(input, candidate),
    /unexpected schedule shape|place every required block/,
  );
});

test("rejects an unchanged schedule for an alternative request", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  const baseline = buildPlan(input);
  const context = buildClaudePlanningContext(input, {
    previousPlanBlocks: baseline.blocks.map(({ taskId, startAt, endAt }) => ({
      taskId,
      startAt,
      endAt,
    })),
  });

  assert.throws(
    () => validateClaudeSchedule(input, candidate, context),
    /same schedule for an alternative request/,
  );
});

test("rejects a Claude schedule that concentrates work beyond the balanced fallback", () => {
  const dates = ["2026-09-14", "2026-09-15", "2026-09-16"];
  const input: SchedulingInput = {
    fixedEvents: [],
    tasks: dates.map((_, index) => ({
      id: `balance-task-${index + 1}`,
      title: `Balance task ${index + 1}`,
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadlineAt: "2026-09-16T12:00:00-05:00",
      estimatedMinutes: 60,
      priority: "must",
      splitting: { allowed: false },
      source: { kind: "manual", label: "Test" },
      estimateConfirmed: true,
    })),
    availability: dates.flatMap((date) => [
      {
        id: `allowed-${date}`,
        startAt: `${date}T08:00:00-05:00`,
        endAt: `${date}T12:00:00-05:00`,
        preference: "allowed" as const,
      },
      {
        id: `preferred-${date}`,
        startAt: `${date}T08:00:00-05:00`,
        endAt: `${date}T12:00:00-05:00`,
        preference: "preferred" as const,
      },
    ]),
    settings: {
      timezone: "America/Chicago",
      horizonStartAt: "2026-09-14T08:00:00-05:00",
      horizonEndAt: "2026-09-16T12:00:00-05:00",
      capacityReservePercent: 0,
      defaultTravelBufferMinutes: 0,
      workRhythm: "flexible",
    },
  };
  const context = buildClaudePlanningContext(input);
  const candidate = validCandidate(input);
  const targetDate = context.loadBalance.eligibleDates[0];
  const usedIntervals: Array<[number, number]> = [];

  context.tasks.flatMap((task) => task.requiredBlocks).forEach((block) => {
    const startAt = block.candidateStartAts.find((candidateStartAt) => {
      const start = Date.parse(candidateStartAt);
      const end = start + block.durationMinutes * 60_000;
      const date = new Intl.DateTimeFormat("en-CA", {
        timeZone: input.settings.timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date(start));
      return date === targetDate && usedIntervals.every(
        ([usedStart, usedEnd]) => end <= usedStart || start >= usedEnd,
      );
    });
    assert.ok(startAt);
    usedIntervals.push([
      Date.parse(startAt),
      Date.parse(startAt) + block.durationMinutes * 60_000,
    ]);
    candidate.placements[block.id] = { startAt };
  });

  assert.throws(
    () => validateClaudeSchedule(input, candidate, context),
    /skewed load distribution/,
  );
});

test("accepts bounded explanatory prose alongside a valid schedule", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  candidate.summary = "The proposal protects the configured 20 percent reserve while placing confirmed work.";

  assert.equal(validateClaudeSchedule(input, candidate).quality.valid, true);
});

test("rejects raw timestamps and unsupported block counts in plan prose", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  candidate.whyThisPlan[0] =
    "The first task is placed before 2026-09-15T22:00:00.000Z.";

  assert.throws(
    () => validateClaudeSchedule(input, candidate),
    /raw timestamp or unsupported block\/session quantifier/,
  );
});

test("a prepared schedule request runs the scheduler once for any number of candidates", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  const expected = validateClaudeSchedule(input, candidate);

  const before = schedulerRunCount();
  const prepared = prepareClaudeSchedule(input);
  assert.equal(prepared.feasible, true);
  if (!prepared.feasible) return;
  assert.throws(() => prepared.validate({}));
  assert.throws(
    () => prepared.validate({ ...candidate, placements: {} }),
    /Claude/,
  );
  const result = prepared.validate(candidate);
  assert.equal(schedulerRunCount() - before, 1);

  assert.deepEqual(result, expected);
  assert.deepEqual(prepared.context, buildClaudePlanningContext(input));
  assert.deepEqual(prepared.baseline, buildPlan(input));
});

test("a prepared schedule request reports infeasible input after one scheduler run", () => {
  const input = demoInput();
  const impossible: FlexibleTask = {
    id: "impossible-prepared-task",
    title: "Impossible prepared task",
    earliestStartAt: "2026-09-14T08:00:00-05:00",
    deadlineAt: "2026-09-14T09:00:00-05:00",
    estimatedMinutes: 240,
    priority: "must",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Test" },
    estimateConfirmed: true,
  };

  const before = schedulerRunCount();
  const prepared = prepareClaudeSchedule({ ...input, tasks: [impossible] });
  assert.equal(schedulerRunCount() - before, 1);
  assert.equal(prepared.feasible, false);
  assert.equal(prepared.baseline.feasibility, "infeasible");
  assert.equal("validate" in prepared, false);
});

test("a prepared schedule request still rejects an unchanged alternative", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  const previousPlanBlocks = buildPlan(input).blocks.map(
    ({ taskId, startAt, endAt }) => ({ taskId, startAt, endAt }),
  );

  const before = schedulerRunCount();
  const prepared = prepareClaudeSchedule(input, { previousPlanBlocks });
  assert.equal(prepared.feasible, true);
  if (!prepared.feasible) return;
  assert.throws(
    () => prepared.validate(candidate),
    /same schedule for an alternative request/,
  );
  assert.equal(schedulerRunCount() - before, 1);
});

test("validating one candidate on its own runs the scheduler once", () => {
  const input = demoInput();
  const candidate = validCandidate(input);
  const before = schedulerRunCount();
  validateClaudeSchedule(input, candidate);
  assert.equal(schedulerRunCount() - before, 1);
});

test("the schedule route leaves every scheduler run to the prepared request", () => {
  const source = readFileSync(
    new URL("../app/api/claude/plan-proposal/route.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /prepareClaudeSchedule\(/);
  assert.match(source, /validate: prepared\.validate/);
  assert.doesNotMatch(source, /buildPlan|buildClaudePlanningContext|validateClaudeSchedule/);
});
