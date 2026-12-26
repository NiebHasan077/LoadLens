import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { readFileSync } from "node:fs";
import {
  CLAUDE_SCHEDULE_SCHEMA,
  PlanRejection,
  prepareClaudeSchedule,
  type RejectionReason,
  validateClaudeSchedule,
} from "../lib/loadlens/claude-schedule.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildClaudePlanningContext } from "../lib/loadlens/planning-context.ts";
import { buildPlan, buildSlots, measurePlan, schedulerRunCount } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, Plan, SchedulingInput } from "../lib/loadlens/types.ts";
import { localDate, toZonedIso } from "../lib/loadlens/zoned-time.ts";
import {
  at,
  DECEMBER_WEEK,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  SUNDAY,
  task,
  THURSDAY,
  week,
  WEDNESDAY,
} from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { validSchedule, wishEntry } from "./helpers/schedule-reply.ts";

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
  // The planner writes the local time of each quarter hour that it looks at.
  const timesWritten = (windows: number) => {
    const { availability, ...rest } = demoInput();
    const { horizonStartAt: startAt, horizonEndAt: endAt } = rest.settings;
    const repeated = Array.from({ length: windows }, (_, index) =>
      ({ id: `all-week-${index}`, startAt, endAt, preference: "allowed" as const }));
    const write = mock.method(Date.prototype, "toISOString");
    try {
      prepareClaudeSchedule({ ...rest, availability: [...availability, ...repeated] });
      return write.mock.callCount();
    } finally {
      write.mock.restore();
    }
  };
  assert.equal(timesWritten(40), timesWritten(1));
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

test("the model reads every time as the student's clocks show it", () => {
  for (let seed = 1; seed <= 20; seed += 1) {
    const input = generatedWeek(seed);
    const { blocks } = buildPlan(input);
    const { freeWindows, previousPlanBlocks, tasks } = buildClaudePlanningContext(input, { previousPlanBlocks: blocks });
    const times = [
      ...[...freeWindows, ...previousPlanBlocks].flatMap(({ endAt, startAt }) => [startAt, endAt]),
      ...tasks.flatMap(({ requiredBlocks }) => requiredBlocks.flatMap(({ candidateStartAts }) => candidateStartAts)),
    ];
    assert.ok(times.length > 0);
    for (const time of times) assert.equal(time, toZonedIso(time, input.settings.timezone), `seed ${seed}`);
  }
});

test("a start counts by its moment, however the model writes it, and the plan stays in UTC", () => {
  const input = demoInput();
  const candidate = validSchedule(input);
  const inUtc = {
    ...candidate,
    placements: candidate.placements.map((entry) => ({ ...entry, startAt: new Date(entry.startAt).toISOString() })),
  };
  const plan = validateClaudeSchedule(input, candidate);
  assert.deepEqual(validateClaudeSchedule(input, inUtc), plan);
  for (const { startAt } of plan.blocks) assert.equal(startAt, new Date(startAt).toISOString());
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
  const withPlacements = (placements: unknown) => ({ wishes: [], placements });
  const withFirst = (startAt: string) => withPlacements([{ ...first, startAt }, ...valid.placements.slice(1)]);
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
    ["shape", demo, withPlacements("none")],
    ["coverage", demo, withPlacements([first, second])],
    ["start", demo, withFirst("tomorrow morning")],
    ["start", demo, withFirst(demo.fixedEvents[0].startAt)],
    ["overlap", twoLabs, withPlacements([one, { ...two, startAt: one.startAt }])],
    ["reserve", busyMonday, withPlacements([{ ...lab, startAt: at(MONDAY, "08:00") }])],
  ];
  for (const [reason, input, answer] of cases) {
    assert.throws(() => validateClaudeSchedule(input, answer), { name: "PlanRejection", reason }, reason);
  }
  // The model is told about the starts in the words of its candidates.
  const [, , , , [, , overlapping]] = cases;
  assert.throws(
    () => validateClaudeSchedule(twoLabs, overlapping),
    (error: unknown) => error instanceof Error && error.message.split(one.startAt).length === 3,
  );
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
    () => prepared.validate({ wishes: [], placements: [] }),
    /Claude/,
  );
  const result = prepared.validate(candidate);
  assert.equal(schedulerRunCount() - before, 1);

  assert.deepEqual(result, expected);
  assert.deepEqual(prepared.context, buildClaudePlanningContext(input));
  assert.deepEqual(prepared.baseline, buildPlan(input));
});

test("a schedule request works out the free time of its week once, however many answers it checks", (t) => {
  const timesFreeTimeIsRead = (run: (input: SchedulingInput) => void) => {
    const input = demoInput();
    const filter = t.mock.fn(input.availability.filter);
    Object.assign(input.availability, { filter });
    run(input);
    return filter.mock.callCount();
  };
  const once = timesFreeTimeIsRead(buildSlots);
  assert.ok(once > 0);
  const { blocks, unscheduled } = buildPlan(demoInput());
  const candidate = validSchedule(demoInput());
  for (const localPlan of [undefined, { blocks, unscheduled }]) {
    assert.equal(timesFreeTimeIsRead((input) => {
      const prepared = prepareClaudeSchedule(input, { localPlan });
      assert.ok(prepared.feasible);
      prepared.validate(candidate);
      prepared.validate(candidate);
    }), once);
  }
});

test("the student's own local plan is the baseline, without a scheduler run, as long as it fits the week", () => {
  const input = week([task("essay", 240), task("reading", 90, { priority: "should" })]);
  const { blocks } = buildPlan(input);
  // Its first block, two hours of the essay, is on a day that the scheduler would not choose.
  const [first, ...others] = blocks;
  const had = {
    blocks: [...others, { ...first, startAt: at(SATURDAY, "09:00"), endAt: at(SATURDAY, "11:00") }],
    unscheduled: [],
  };
  const runs = schedulerRunCount();
  const kept = prepareClaudeSchedule(input, { localPlan: had });
  assert.ok(kept.feasible);
  assert.equal(schedulerRunCount(), runs);
  assert.deepEqual(kept.baseline, { ...buildPlan(input), ...had, ...measurePlan(input, had) });
  assert.equal(kept.context.loadBalance.maximumPeakMinutes, kept.baseline.metrics.peakDailyFlexibleMinutes);
  assert.deepEqual(kept.context.tasks.map(({ requiredBlocks }) => requiredBlocks.length), [2, 1]);

  // One that leaves work out, or gives a task the work of another one, is not taken.
  const unfit = [others, had.blocks.map((block) => ({ ...block, taskId: "essay" }))];
  for (const wrong of unfit) {
    const { baseline } = prepareClaudeSchedule(input, { localPlan: { blocks: wrong, unscheduled: [] } });
    assert.deepEqual(baseline, buildPlan(input));
  }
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

// Seven tasks of an hour, of which the local plan puts one on each day.
const SEVEN_HOURS = week(Array.from({ length: 7 }, (_, index) =>
  task(`task-${index + 1}`, 60, { splitting: { allowed: false } })));

/** The local plan's answer, with the work of some days at other times. */
function movedDays(input: SchedulingInput, moves: Record<string, string>) {
  const starts = Object.entries(moves).map(([date, to]) => {
    const block = buildPlan(input).blocks.find(({ startAt }) => localDate(startAt, input.settings.timezone) === date);
    assert.ok(block, `the local plan has work on ${date}`);
    return [block.startAt, to];
  });
  return validSchedule(input, Object.fromEntries(starts)).placements;
}

/** One wish as the model returns it, with null for what a test leaves out. */
function prepared(input: SchedulingInput, wishes?: string) {
  const result = prepareClaudeSchedule(input, { wishes });
  assert.ok(result.feasible);
  return result;
}

test("the model gets the student's wishes with the days they can be about, and how busy a day may get for them", () => {
  assert.equal(prepared(SEVEN_HOURS).context.wishes, null);
  assert.equal(prepared(SEVEN_HOURS, " \n").context.wishes, null);

  const { baseline, context } = prepared(SEVEN_HOURS, "  Keep Friday free.\n");
  assert.equal(baseline.metrics.peakDailyFlexibleMinutes, 60);
  assert.deepEqual(context.wishes, {
    inWords: "Keep Friday free.",
    days: [
      { name: "Monday", date: MONDAY },
      { name: "Tuesday", date: "2026-12-22" },
      { name: "Wednesday", date: WEDNESDAY },
      { name: "Thursday", date: THURSDAY },
      { name: "Friday", date: FRIDAY },
      { name: "Saturday", date: SATURDAY },
      { name: "Sunday", date: SUNDAY },
    ],
    lightDayMinutes: 60,
    maximumPeakMinutes: 180,
  });

  // Midweek the days that are over are gone, and a day without free time stays.
  const settings = { ...SEVEN_HOURS.settings, horizonStartAt: at(THURSDAY, "13:15") };
  const party = event("Party", at(SATURDAY, "00:00"), at(SATURDAY, "23:45"));
  const tasks = [task("essay", 60, { earliestStartAt: at(THURSDAY, "13:15") })];
  const midweek = prepared({ ...SEVEN_HOURS, settings, tasks, fixedEvents: [party] }, "Keep Saturday light").context;
  assert.equal(midweek.loadBalance.eligibleDates.includes(SATURDAY), false);
  assert.deepEqual(midweek.wishes?.days.map(({ date }) => date), [THURSDAY, FRIDAY, SATURDAY, SUNDAY]);
});

test("a wish may make the busiest day up to two hours busier, and nothing else may", () => {
  const freeFriday = [wishEntry("Friday free", "free-day", { dates: [FRIDAY] })];
  const { validate } = prepared(SEVEN_HOURS, "Please keep Friday free, and do the shopping early");
  const onWednesday = (...dates: string[]) =>
    movedDays(SEVEN_HOURS, Object.fromEntries(dates.map((date, index) => [date, at(WEDNESDAY, `1${index + 2}:00`)])));

  const plan = validate({ wishes: freeFriday, placements: onWednesday(FRIDAY) });
  assert.equal(plan.metrics.peakDailyFlexibleMinutes, 120);
  assert.deepEqual(plan.wishes, {
    inWords: "Please keep Friday free, and do the shopping early",
    read: [{ words: "Friday free", kind: "free-day", dates: [FRIDAY] }],
  });
  // Two hours above the local plan's busiest day is the most.
  assert.equal(
    validate({ wishes: freeFriday, placements: onWednesday(FRIDAY, SATURDAY) }).metrics.peakDailyFlexibleMinutes,
    180,
  );
  assert.throws(
    () => validate({ wishes: freeFriday, placements: onWednesday(FRIDAY, SATURDAY, SUNDAY) }),
    { name: "PlanRejection", reason: "balance", message: /peak <= 180;.* peak 240/ },
  );

  // A busier day that brings the wishes no nearer has no reason.
  const noNearer = { name: "PlanRejection", reason: "balance", message: /peak <= 60 and spread <= 0;.*no nearer/ };
  assert.throws(() => validate({ wishes: freeFriday, placements: onWednesday(SATURDAY) }), noNearer);
  const other = [wishEntry("do the shopping early", "other")];
  assert.throws(() => validate({ wishes: other, placements: onWednesday(FRIDAY) }), noNearer);
  assert.deepEqual(validate({ wishes: other, placements: onWednesday() }).wishes?.read, [
    { words: "do the shopping early", kind: "other" },
  ]);

  // Without wishes from the student, what the model says about them counts for nothing.
  const without = prepared(SEVEN_HOURS);
  assert.throws(() => without.validate({ wishes: freeFriday, placements: onWednesday(FRIDAY) }), { reason: "balance" });
  assert.equal("wishes" in without.validate({ wishes: freeFriday, placements: onWednesday() }), false);
});

test("an AI plan that goes against the wishes more than the local plan is turned down, in minutes", () => {
  const { baseline, validate } = prepared(SEVEN_HOURS, "No work after 8 PM. Friday light");
  const read = [wishEntry("No work after 8 PM", "not-after", { time: "20:00" }), wishEntry("Friday light", "light-day", { dates: [FRIDAY] })];
  const inTheEvening = movedDays(SEVEN_HOURS, { [SUNDAY]: at(SUNDAY, "20:00"), [FRIDAY]: at(FRIDAY, "19:30") });
  assert.throws(
    () => validate({ wishes: read, placements: inTheEvening }),
    (error: unknown) => {
      assert.ok(error instanceof PlanRejection);
      assert.equal(error.reason, "wishes");
      assert.match(error.message, /90 minutes .* 0 minutes/);
      assert.match(error.message, /not-after: 90, and 0 in LoadLens's own plan; light-day: 0, and 0/);
      assert.doesNotMatch(error.message, /8 PM|Friday/);
      return true;
    },
  );
  assert.equal(baseline.metrics.scheduledMinutes, 420);
});

test("a wish that the model lists again weighs no more than once", () => {
  // Slides leave Friday, which the student wants free. The lab goes into an evening, which they do not want.
  const whole = { splitting: { allowed: false } } as const;
  const input = week([
    task("lab", 120, { ...whole, deadlineAt: at(THURSDAY, "20:00") }),
    task("essay", 120, { ...whole, deadlineAt: at(THURSDAY, "20:00") }),
    task("reading", 120, { ...whole, deadlineAt: at(FRIDAY, "20:00") }),
    task("quiz", 60, { ...whole, deadlineAt: at(FRIDAY, "20:00") }),
    task("slides", 60, { ...whole, deadlineAt: at(FRIDAY, "20:00") }),
  ]);
  const { baseline, validate } = prepared(input, "Keep Friday free. No work after 6 PM.");
  const start = (id: string) => baseline.blocks.find(({ taskId }) => taskId === id)?.startAt ?? "";
  assert.equal(localDate(start("slides"), "America/Chicago"), FRIDAY);
  const { placements } = validSchedule(input, {
    [start("slides")]: at(WEDNESDAY, "13:00"),
    [start("lab")]: at(MONDAY, "18:00"),
  });
  const free = wishEntry("Keep Friday free", "free-day", { dates: [FRIDAY] });
  const evening = wishEntry("No work after 6 PM", "not-after", { time: "18:00" });
  for (const times of [1, 2, 3]) {
    const wishes = [...Array(times).fill(free), evening];
    assert.throws(() => validate({ wishes, placements }), { reason: "wishes" }, `${times} times`);
  }
});

test("a wish never loosens the reserve or a deadline", () => {
  // Monday has two free hours, of which the reserve keeps half an hour, so the
  // local plan puts the lab on another day.
  const trip = event("Trip", at(MONDAY, "10:00"), at(MONDAY, "22:00"));
  const labWeek = week([task("lab", 120, { splitting: { allowed: false } })], [trip]);
  const labDate = localDate(buildPlan(labWeek).blocks[0].startAt, labWeek.settings.timezone);
  assert.throws(
    () => prepared(labWeek, "I would rather work on Monday only").validate({
      wishes: [wishEntry("on Monday only", "free-day", { dates: DECEMBER_WEEK.dates.slice(1) })],
      placements: movedDays(labWeek, { [labDate]: at(MONDAY, "08:00") }),
    }),
    { reason: "reserve" },
  );

  const essayWeek = week([task("essay", 60, { deadlineAt: at(WEDNESDAY, "12:00") })]);
  const essayDate = localDate(buildPlan(essayWeek).blocks[0].startAt, essayWeek.settings.timezone);
  assert.throws(
    () => prepared(essayWeek, "Nothing before Thursday please").validate({
      wishes: [wishEntry("Nothing before Thursday", "free-day", { dates: DECEMBER_WEEK.dates.slice(0, 3) })],
      placements: movedDays(essayWeek, { [essayDate]: at(THURSDAY, "09:00") }),
    }),
    { reason: "start" },
  );
});

test("wishes that the model misread are turned down before the plan is weighed", () => {
  const { validate } = prepared(SEVEN_HOURS, "Friday light");
  const { placements } = validSchedule(SEVEN_HOURS);
  for (const [entry, problem] of [
    [wishEntry("Saturday light", "light-day", { dates: [SATURDAY] }), /wishes\[0\]\.words/],
    [wishEntry("Friday light", "light-day", { dates: ["2026-12-28"] }), /wishes\[0\]\.dates/],
    [wishEntry("Friday light", "task-time", { taskId: "thesis", partOfDay: "morning" }), /wishes\[0\]\.taskId/],
  ] as const) {
    assert.throws(() => validate({ wishes: [entry], placements }), { name: "PlanRejection", reason: "wishes", message: problem });
  }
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
        plan = prepared.validate({ wishes: [], placements });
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

test("the schedule output format comes from its one definition, and asks for the wishes first", () => {
  // Copied here so that a change to what the model receives is deliberate.
  assert.deepEqual(CLAUDE_SCHEDULE_SCHEMA, {
    type: "object",
    additionalProperties: false,
    properties: {
      wishes: {
        type: "array",
        description: "The wishes in wishes.inWords, one entry for each. Empty when wishes is null.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            words: {
              type: "string",
              description: "The passage of wishes.inWords that says it, copied word for word.",
            },
            kind: {
              type: "string",
              enum: ["light-day", "free-day", "not-before", "not-after", "task-time", "other"],
              description: "What the wish is about, as the instructions explain it.",
            },
            dates: {
              anyOf: [{ type: "array", items: { type: "string" } }, { type: "null" }],
              description:
                "For light-day, free-day, not-before and not-after: the days it is about, as dates from wishes.days, or null for every day.",
            },
            time: {
              type: ["string", "null"],
              description: "For not-before and not-after: the local time as HH:MM, from 00:00 to 23:59.",
            },
            taskId: { type: ["string", "null"], description: "For task-time: the id of the task." },
            partOfDay: {
              anyOf: [{ type: "string", enum: ["morning", "afternoon", "evening"] }, { type: "null" }],
              description: "For task-time.",
            },
          },
          required: ["words", "kind", "dates", "time", "taskId", "partOfDay"],
        },
      },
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
    required: ["wishes", "placements"],
  });
});

test("the schedule check names each wrong shape", () => {
  const input = demoInput();
  const candidate = validSchedule(input);
  const [first, ...rest] = candidate.placements;
  const cases: Array<[unknown, RegExp]> = [
    [{ ...candidate, headline: "A calm week" }, /unexpected schedule shape: headline is not part of the contract$/],
    [{}, /unexpected schedule shape: wishes is missing$/],
    [{ wishes: [] }, /unexpected schedule shape: placements is missing$/],
    [{ ...candidate, wishes: [{}] }, /invalid wish: wishes\[0\]\.words is missing$/],
    [
      { ...candidate, placements: [{ blockId: first.blockId }, ...rest] },
      /invalid placement: placements\[0\]\.startAt is missing$/,
    ],
  ];
  const offGrid = toZonedIso(Date.parse(first.startAt) + 7 * 60_000, input.settings.timezone);
  const disguised = `${new Date(offGrid).toUTCString()} (private text the student typed)`;
  assert.throws(
    () => validateClaudeSchedule(input, { ...candidate, placements: [{ ...first, startAt: disguised }, ...rest] }),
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
