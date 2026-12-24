import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { readFileSync } from "node:fs";
import {
  buildClaudePlanningContext,
  CLAUDE_SCHEDULE_SCHEMA,
  prepareClaudeSchedule,
  type RejectionReason,
  validateClaudeSchedule,
} from "../lib/loadlens/claude-schedule.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan, measurePlan, schedulerRunCount } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, Plan, SchedulingInput } from "../lib/loadlens/types.ts";
import { at, event, MONDAY, task, week } from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { validSchedule } from "./helpers/schedule-reply.ts";

function demoInput(): SchedulingInput {
  const scenario = createDemoScenario();
  return {
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  };
}

test("study windows that overlap take no more work than one, since a request may repeat them", () => {
  // Reading a slot's local date from Intl is what costs time.
  const datesRead = (windows: number) => {
    const { availability, ...rest } = demoInput();
    const { horizonStartAt: startAt, horizonEndAt: endAt } = rest.settings;
    const repeated = Array.from({ length: windows }, (_, index) =>
      ({ id: `all-week-${index}`, startAt, endAt, preference: "allowed" as const }));
    const read = mock.method(Intl.DateTimeFormat.prototype, "formatToParts");
    try {
      prepareClaudeSchedule({ ...rest, availability: [...availability, ...repeated] });
      return read.mock.callCount();
    } finally {
      read.mock.restore();
    }
  };
  assert.equal(datesRead(40), datesRead(1));
});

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
  const plan = validateClaudeSchedule(input, validSchedule(input));

  assert.equal(plan.status, "proposed");
  assert.match(plan.id, /^claude-proposal-/);
  assert.equal(plan.metrics.scheduledMinutes, buildPlan(input).metrics.scheduledMinutes);
});

test("a week whose must-do work does not fit gets no AI plan", () => {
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
  const candidate = validSchedule(input);
  candidate.placements.shift();

  assert.throws(
    () => validateClaudeSchedule(input, candidate),
    /place every required block/,
  );
});

test("a plan that breaks a rule is turned down with a code that names no task", () => {
  const demo = demoInput();
  const valid = validSchedule(demo);
  const [first, second] = valid.placements;
  const withFirst = (startAt: string) => ({ placements: [{ ...first, startAt }, ...valid.placements.slice(1)] });
  // Monday has two free hours, of which the reserve keeps half an hour. The
  // local plan puts the lab on another day.
  const busyMonday = week(
    [task("lab", 120, { splitting: { allowed: false } })],
    [event("Trip", at(MONDAY, "10:00"), at(MONDAY, "22:00"))],
  );
  const lab = validSchedule(busyMonday).placements[0];
  const twoLabs = week(["one", "two"].map((id) => task(id, 60, { splitting: { allowed: false } })));
  const [one, two] = validSchedule(twoLabs).placements;

  const cases: Array<[RejectionReason, SchedulingInput, unknown]> = [
    ["shape", demo, { ...valid, placements: "none" }],
    ["coverage", demo, { placements: [first, second] }],
    ["start", demo, withFirst("tomorrow morning")],
    ["start", demo, withFirst(demo.fixedEvents[0].startAt)],
    ["overlap", twoLabs, { placements: [one, { ...two, startAt: one.startAt }] }],
    ["reserve", busyMonday, { placements: [{ ...lab, startAt: at(MONDAY, "08:00") }] }],
  ];
  for (const [reason, input, answer] of cases) {
    assert.throws(() => validateClaudeSchedule(input, answer), { name: "PlanRejection", reason }, reason);
  }
});

test("the schedule output format is the same for every request", () => {
  // Block IDs and legal start times travel in the prompt, never in the schema.
  const text = JSON.stringify(CLAUDE_SCHEDULE_SCHEMA);
  for (const input of [demoInput(), { ...demoInput(), tasks: demoInput().tasks.slice(1) }]) {
    for (const block of buildClaudePlanningContext(input).tasks.flatMap((task) => task.requiredBlocks)) {
      assert.equal(text.includes(block.id), false, block.id);
      assert.equal(block.candidateStartAts.some((startAt) => text.includes(startAt)), false, block.id);
    }
  }
  // To the type system the schema is plain JSON; this test reads the parts it checks.
  const { placements } = (CLAUDE_SCHEDULE_SCHEMA as {
    properties: {
      placements: {
        type: string;
        items: { required: string[]; additionalProperties: boolean; properties: object };
      };
    };
  }).properties;
  assert.equal(placements.type, "array");
  assert.deepEqual(placements.items.required, ["blockId", "startAt"]);
  assert.equal(placements.items.additionalProperties, false);
  assert.deepEqual(Object.keys(placements.items.properties), ["blockId", "startAt"]);
});

test("rejects every start that is not one of the block's legal starts", () => {
  const input = demoInput();
  const context = buildClaudePlanningContext(input);
  const task = context.tasks[0];
  const block = task.requiredBlocks[0];
  const legal = new Set(context.tasks.flatMap((entry) => entry.requiredBlocks)
    .find((entry) => entry.id === block.id)?.candidateStartAts);
  const minutes = (count: number) => count * 60_000;
  const illegalStarts: Record<string, string> = {
    "off the 15-minute grid": new Date(Date.parse(block.candidateStartAts[0]) + minutes(5)).toISOString(),
    "before the task may start": new Date(Date.parse(task.earliestStartAt) - minutes(15)).toISOString(),
    "ending after the deadline": new Date(
      Date.parse(task.deadlineAt) - minutes(block.durationMinutes) + minutes(15),
    ).toISOString(),
    "during a fixed event": new Date(Date.parse(input.fixedEvents[0].startAt)).toISOString(),
    "after the planning horizon": new Date(Date.parse(context.horizonEndAt) + minutes(60)).toISOString(),
  };
  for (const [reason, startAt] of Object.entries(illegalStarts)) {
    assert.equal(legal.has(startAt), false, `${reason} must be illegal for this test`);
    const candidate = validSchedule(input);
    candidate.placements = candidate.placements.map((entry) =>
      entry.blockId === block.id ? { ...entry, startAt } : entry
    );
    assert.throws(
      () => validateClaudeSchedule(input, candidate),
      new RegExp(`${block.id}.*not one of its candidateStartAts`),
      reason,
    );
  }

  const malformed = validSchedule(input);
  malformed.placements[0] = { ...malformed.placements[0], startAt: "tomorrow morning" };
  assert.throws(() => validateClaudeSchedule(input, malformed), /invalid placement/);
});

test("rejects a placement list that repeats, invents or pads a block", () => {
  const input = demoInput();
  const repeated = validSchedule(input);
  repeated.placements[1] = { ...repeated.placements[1], blockId: repeated.placements[0].blockId };
  const invented = validSchedule(input);
  invented.placements[0] = { ...invented.placements[0], blockId: "made-up-block" };
  const extra = validSchedule(input);
  extra.placements.push({ ...extra.placements[0] });
  for (const candidate of [repeated, invented, extra]) {
    assert.throws(() => validateClaudeSchedule(input, candidate), /place every required block exactly once/);
  }

  const padded = validSchedule(input);
  const withEnd = { ...padded, placements: padded.placements.map((entry, index) =>
    index === 0 ? { ...entry, endAt: entry.startAt } : entry
  ) };
  assert.throws(() => validateClaudeSchedule(input, withEnd), /invalid placement/);
});

test("rejects an unchanged schedule for an alternative request", () => {
  const input = demoInput();
  const candidate = validSchedule(input);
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
    { name: "PlanRejection", reason: "unchanged", message: /same schedule for an alternative request/ },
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
  const candidate = validSchedule(input);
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
    const placement = candidate.placements.find((entry) => entry.blockId === block.id);
    assert.ok(placement);
    placement.startAt = startAt;
  });

  assert.throws(
    () => validateClaudeSchedule(input, candidate, context),
    { name: "PlanRejection", reason: "balance", message: /skewed load distribution/ },
  );
});

test("a prepared schedule request runs the scheduler once for any number of candidates", () => {
  const input = demoInput();
  const candidate = validSchedule(input);
  const expected = validateClaudeSchedule(input, candidate);

  const before = schedulerRunCount();
  const prepared = prepareClaudeSchedule(input);
  assert.equal(prepared.feasible, true);
  if (!prepared.feasible) return;
  assert.throws(() => prepared.validate({}));
  assert.throws(
    () => prepared.validate({ placements: [] }),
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
  const candidate = validSchedule(input);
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

// The planner measures the plan on screen again as the week goes by, so the
// numbers would jump if an AI plan came with others.
test("a validated AI plan has the numbers that measuring it gives", () => {
  let moved = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    const input = generatedWeek(seed);
    const prepared = prepareClaudeSchedule(input);
    if (!prepared.feasible) continue;
    const random = seeded(seed);
    const pick = <Item>(items: Item[]) => items[Math.floor(random() * items.length)];
    const requiredBlocks = prepared.context.tasks.flatMap((task) => task.requiredBlocks);
    const candidate = validSchedule(input);
    // The scheduler's own placements first, then some with one block elsewhere.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const placements = structuredClone(candidate.placements);
      const other = attempt > 0 && placements.length > 0 ? pick(placements) : null;
      if (other) {
        other.startAt = pick(requiredBlocks.find((block) => block.id === other.blockId)?.candidateStartAts ?? []);
      }
      let plan: Plan;
      try {
        plan = prepared.validate({ placements });
      } catch (error) {
        assert.match(String(error), /Overlapping placements|skewed load distribution/);
        continue;
      }
      if (other) moved += 1;
      const { feasibility, metrics, issues } = plan;
      assert.deepEqual({ feasibility, metrics, issues }, measurePlan(input, plan), `seed ${seed}`);
    }
  }
  assert.ok(moved > 50, `only ${moved} plans had a block elsewhere`);
});

test("validating one candidate on its own runs the scheduler once", () => {
  const input = demoInput();
  const candidate = validSchedule(input);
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

test("the schedule output format comes from its one definition, and asks for placements only", () => {
  // Copied here so that a change to what the model receives is deliberate.
  assert.deepEqual(CLAUDE_SCHEDULE_SCHEMA, {
    type: "object",
    additionalProperties: false,
    properties: {
      placements: {
        type: "array",
        description:
          "One entry for every required block ID in the planning context, each exactly once.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            blockId: {
              type: "string",
              description: "A required block ID from the planning context.",
            },
            startAt: {
              type: "string",
              description: "One of that block's candidateStartAts, copied exactly.",
            },
          },
          required: ["blockId", "startAt"],
        },
      },
    },
    required: ["placements"],
  });
});

test("the schedule check names each wrong shape", () => {
  const input = demoInput();
  const candidate = validSchedule(input);
  const [first, ...rest] = candidate.placements;
  const cases: Array<[unknown, RegExp]> = [
    [{ ...candidate, headline: "A calm week" }, /unexpected schedule shape: headline is not part of the contract$/],
    [{}, /unexpected schedule shape: placements is missing$/],
    [{ placements: [{ blockId: first.blockId }, ...rest] }, /invalid placement: placements\[0\]\.startAt is missing$/],
  ];
  const offGrid = new Date(Date.parse(first.startAt) + 7 * 60_000).toISOString();
  const disguised = `${new Date(offGrid).toUTCString()} (private text the student typed)`;
  assert.throws(
    () => validateClaudeSchedule(input, { placements: [{ ...first, startAt: disguised }, ...rest] }),
    (error: unknown) =>
      error instanceof Error &&
      error.message.includes(offGrid) &&
      !error.message.includes("private text"),
  );
  for (const [value, message] of cases) {
    // assert.throws matches a RegExp against the error's name and message together.
    assert.throws(() => validateClaudeSchedule(input, value), message);
  }
});
