import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import {
  blocksAhead,
  haveSameStart,
  localPlanFor,
  planAsOf,
  planAt,
  planRest,
  restOfWeek,
  withBlockEnding,
  withBlocksBack,
} from "../lib/loadlens/replan.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { minutesOf } from "../lib/loadlens/scheduling-helpers.ts";
import type { Plan } from "../lib/loadlens/types.ts";
import { localDate, localMinuteOfDay } from "../lib/loadlens/zoned-time.ts";
import {
  at,
  DECEMBER_WEEK as WEEK,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
  withLastBlockLater,
} from "./helpers/december-week.ts";
import { generatedWeek, seeded, SLOT } from "./helpers/generated-week.ts";
import { demoWeekMovedTo } from "./helpers/moved-week.ts";

const HOUR = 3_600_000;

/** A plan's blocks as task, start and end, which is all that a student sees of them. */
function placements(plan: Plan, from = -Infinity, to = Infinity) {
  return plan.blocks
    .filter((block) => Date.parse(block.startAt) >= from && Date.parse(block.startAt) < to)
    .map((block) => `${block.taskId} ${Date.parse(block.startAt)} ${Date.parse(block.endAt)}`);
}

function minutes(plan: Plan, taskId?: string) {
  return plan.blocks
    .filter((block) => taskId === undefined || block.taskId === taskId)
    .reduce((sum, block) => sum + (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000, 0);
}

test("the demo week, and a week that has not started, are planned whole", () => {
  const { fixedEvents, tasks, availability, settings } = createDemoScenario();
  const demo = { fixedEvents, tasks, availability, settings };
  const demoPlan = buildPlan(demo);
  assert.deepEqual(planAt(demo, demoPlan, Date.parse("2026-12-23T21:07:00Z")), demoPlan);

  const { input } = demoWeekMovedTo(WEEK);
  const plan = buildPlan(input);
  for (const now of [at(MONDAY, "07:52"), at(MONDAY, "08:00")]) {
    assert.deepEqual(planAt(input, plan, Date.parse(now)), plan, now);
  }
});

test("replans all through a week keep what has started and plan only the rest, from then on", () => {
  let keptBlocks = 0;
  let movedBlocks = 0;
  for (let seed = 1; seed <= 40; seed += 1) {
    let input = generatedWeek(seed);
    const next = seeded(1_000 + seed);
    const weekEnd = Date.parse(input.settings.horizonEndAt);
    let plan = buildPlan(input);
    let now = Date.parse(input.settings.horizonStartAt);
    while (now < weekEnd) {
      now += Math.ceil(next() * 40 * HOUR); // up to 40 hours on, at any millisecond
      const label = `seed ${seed} at ${new Date(now).toISOString()}`;
      // Something changes before each replan: a task takes longer than its estimate.
      const longer = Math.floor(next() * input.tasks.length);
      input = {
        ...input,
        tasks: input.tasks.map((own, index) =>
          index === longer ? { ...own, estimatedMinutes: own.estimatedMinutes + 15 * Math.ceil(next() * 8) } : own),
      };
      const replanned = planAt(input, plan, now);
      const blocks = replanned.blocks.map((block) => ({
        ...block,
        start: Date.parse(block.startAt),
        end: Date.parse(block.endAt),
      }));

      // Exactly the started blocks stay, so nothing new is placed in the past.
      const started = placements(plan, -Infinity, now);
      assert.deepEqual(placements(replanned, -Infinity, now), started, label);
      assert.deepEqual(placements({ ...plan, blocks: restOfWeek(input, plan, now).started }), started, label);
      assert.equal(new Set(blocks.map((block) => block.id)).size, blocks.length, `${label}: block ids repeat`);

      for (const [index, block] of blocks.entries()) {
        const own = input.tasks.find((candidate) => candidate.id === block.taskId);
        assert.ok(own && block.start >= Date.parse(own.earliestStartAt) && block.end <= Date.parse(own.deadlineAt), label);
        for (let slot = block.start; slot < block.end; slot += SLOT) {
          assert.ok(
            input.availability.some((open) => slot >= Date.parse(open.startAt) && slot + SLOT <= Date.parse(open.endAt)),
            `${label}: ${block.id} is outside the available time`,
          );
        }
        for (const other of [
          ...blocks.slice(index + 1),
          ...input.fixedEvents.map((item) => ({ id: item.id, start: Date.parse(item.startAt), end: Date.parse(item.endAt) })),
        ]) {
          assert.ok(block.end <= other.start || block.start >= other.end, `${label}: ${block.id} overlaps ${other.id}`);
        }
      }

      for (const own of input.tasks) {
        const unscheduled = replanned.unscheduled.find((work) => work.taskId === own.id)?.remainingMinutes ?? 0;
        assert.equal(minutes(replanned, own.id) + unscheduled, own.estimatedMinutes, `${label}: minutes of ${own.id}`);
      }
      assert.equal(replanned.metrics.scheduledMinutes, minutes(replanned), label);
      // The same moment gives the same plan, however often the student replans.
      assert.deepEqual(planAt(input, replanned, now), replanned, label);
      // A plan just made already has the numbers of this moment.
      assert.deepEqual(planAsOf(input, replanned, now), replanned, label);

      keptBlocks += started.length;
      movedBlocks += placements(plan, now).filter((placement) => !placements(replanned).includes(placement)).length;
      plan = replanned;
    }
  }
  // The weeks exercise both sides, so the checks above are not vacuous.
  assert.ok(keptBlocks > 200 && movedBlocks > 50, `${keptBlocks} kept, ${movedBlocks} moved`);
});

test("work that was not done is planned again from now on, and can be taken back", () => {
  let plannedAgain = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const input = generatedWeek(seed);
    const plan = buildPlan(input);
    const next = seeded(2_000 + seed);
    const [start, end] = [input.settings.horizonStartAt, input.settings.horizonEndAt].map(Date.parse);
    const now = start + Math.floor(next() * (end - start));
    const { started } = restOfWeek(input, plan, now);
    if (started.length === 0) continue;
    const label = `seed ${seed} at ${new Date(now).toISOString()}`;
    const skipped = started[Math.floor(next() * started.length)];
    // Some students did nothing of the block, and others the first part of it.
    const doneUntil = Date.parse(skipped.startAt) + Math.floor(next() * minutesOf([skipped]) / 15) * SLOT;
    const followed = withBlockEnding(plan, skipped, new Date(doneUntil).toISOString());
    const replanned = planAt(input, followed, now);

    // Only that part of the block has left the past, and all of its minutes are still there.
    const kept = started.map((block) => block === skipped ? { ...block, endAt: new Date(doneUntil).toISOString() } : block)
      .filter((block) => minutesOf([block]) > 0);
    assert.deepEqual(placements(replanned, -Infinity, now), placements({ ...plan, blocks: kept }), label);
    for (const own of input.tasks) {
      const unscheduled = replanned.unscheduled.find((work) => work.taskId === own.id)?.remainingMinutes ?? 0;
      assert.equal(minutes(replanned, own.id) + unscheduled, own.estimatedMinutes, `${label}: minutes of ${own.id}`);
    }
    plannedAgain += Number(minutes(replanned, skipped.taskId) >= minutes(plan, skipped.taskId));

    const back = withBlocksBack(input, replanned, [skipped], now);
    assert.ok(haveSameStart(input, plan, back, now), label);
    assert.deepEqual(planAt(input, back, now), planAt(input, plan, now), label);
  }
  // Many of the weeks still have room for the work, so the checks above are not vacuous.
  assert.ok(plannedAgain > 10, `${plannedAgain} planned again`);
});

test("finished work is neither planned again nor missed after its deadline", () => {
  const input = week([task("essay", 240, { deadlineAt: at(TUESDAY, "22:00") }), task("reading", 300)]);
  const plan = buildPlan(input);
  const wednesday = Date.parse(at(WEDNESDAY, "15:07"));
  const replanned = planAt(input, plan, wednesday);
  assert.deepEqual(placements(replanned).filter((block) => block.startsWith("essay")), placements(plan).filter((block) => block.startsWith("essay")));
  assert.equal(minutes(replanned, "reading"), 300);
  assert.deepEqual(replanned.unscheduled, []);
  assert.notEqual(replanned.feasibility, "infeasible");

  // The rest that the AI gets names only what is left, from now on, in the week's own time.
  const rest = restOfWeek(input, plan, wednesday);
  assert.equal(rest.input.settings.horizonStartAt, "2026-12-23T15:15:00-06:00");
  assert.deepEqual(rest.input.tasks.map((left) => left.id), ["reading"]);
  assert.equal(rest.input.tasks[0].estimatedMinutes, 300 - minutes({ ...plan, blocks: rest.started }, "reading"));
  assert.ok(rest.input.availability.every((open) => Date.parse(open.endAt) > wednesday));
});

test("a block in progress runs to its end before anything else starts", () => {
  const essay = task("essay", 120, { splitting: { allowed: false }, deadlineAt: at(MONDAY, "22:00") });
  const plan = buildPlan(week([essay]));
  const start = Date.parse(plan.blocks[0].startAt);
  const quiz = task("quiz", 120, { deadlineAt: at(MONDAY, "22:00") });
  const replanned = planAt(week([essay, quiz]), plan, start + 40 * 60_000);
  assert.deepEqual(placements(replanned, start, start + 1), placements(plan));
  const [first] = replanned.blocks.filter((block) => block.taskId === "quiz");
  assert.ok(Date.parse(first.startAt) >= start + 2 * HOUR, `the quiz starts at ${first.startAt}`);
  assert.equal(minutes(replanned, "quiz"), 120);
});

test("what is left of a split task still divides into blocks when its estimate changes", () => {
  const essay = task("essay", 240, { splitting: { allowed: true, minimumBlockMinutes: 90 } });
  const plan = buildPlan(week([essay]));
  const now = Date.parse(plan.blocks[0].startAt) + 60_000;
  assert.equal(minutes(plan), 240);
  const started = minutes({ ...plan, blocks: plan.blocks.slice(0, 1) });
  // 150 minutes are left. No two blocks of 90 to 120 minutes make that, but two shorter ones do.
  const longer = planAt(week([{ ...essay, estimatedMinutes: started + 150 }]), plan, now);
  assert.deepEqual(longer.unscheduled, []);
  assert.equal(minutes(longer), started + 150);
  // An estimate below the time already spent leaves nothing to plan.
  const shorter = planAt(week([{ ...essay, estimatedMinutes: 90 }]), plan, now);
  assert.deepEqual(placements(shorter), placements(plan).slice(0, 1));
  assert.deepEqual(shorter.unscheduled, []);
});

test("events that clashed on Monday do not make the rest of the week infeasible", () => {
  const clash = [
    event("dentist", at(MONDAY, "10:00"), at(MONDAY, "11:00")),
    event("call", at(MONDAY, "10:30"), at(MONDAY, "11:30")),
  ];
  const input = week([task("essay", 120)], clash);
  assert.equal(buildPlan(input).feasibility, "infeasible");
  assert.equal(planAt(input, null, Date.parse(at(MONDAY, "10:20"))).feasibility, "infeasible");
  assert.equal(planAt(input, null, Date.parse(at(TUESDAY, "09:00"))).feasibility, "feasible");
});

test("today's started work counts in today's load, so replanning all day does not pile the week onto it", () => {
  const input = week([task("essay", 900), task("lab", 300)]);
  const dailyMinutes = (plan: Plan) => {
    const days = new Map(WEEK.dates.map((date) => [date, 0]));
    for (const block of plan.blocks) {
      const date = localDate(block.startAt, WEEK.timeZone);
      days.set(date, days.get(date)! + minutes({ ...plan, blocks: [block] }));
    }
    return [...days.values()];
  };
  let plan = planAt(input, null, Date.parse(at(WEDNESDAY, "08:00")));
  const morning = dailyMinutes(plan);
  assert.deepEqual(morning, [0, 0, 240, 240, 240, 240, 240]);
  for (let hour = 9; hour <= 21; hour += 1) {
    plan = planAt(input, plan, Date.parse(at(WEDNESDAY, `${String(hour).padStart(2, "0")}:01`)));
    // Without today's started work, Wednesday would hold 13 hours by the evening.
    assert.deepEqual(dailyMinutes(plan), morning, `at ${hour}:01`);
  }
});

test("a plan's numbers count today's started work and leave past days out of the balance", () => {
  // Monday held two hours; Wednesday held one hour before the replan and gets another.
  const past = task("past", 120, { deadlineAt: at(MONDAY, "22:00") });
  const morning = task("morning", 60, { earliestStartAt: at(WEDNESDAY, "08:00"), deadlineAt: at(WEDNESDAY, "10:00") });
  const evening = task("evening", 60, { earliestStartAt: at(WEDNESDAY, "18:00"), deadlineAt: at(WEDNESDAY, "20:00") });
  const input = week([past, morning, evening]);
  const plan = planAt(input, buildPlan(input), Date.parse(at(WEDNESDAY, "15:00")));
  assert.equal(plan.metrics.scheduledMinutes, 240);
  assert.deepEqual(
    [
      plan.metrics.peakDailyFlexibleMinutes,
      plan.metrics.dailyFlexibleLoadSpreadMinutes,
      plan.metrics.dailyFlexibleAverageMinutes,
      plan.metrics.activeFlexibleDays,
    ],
    [120, 120, 24, 1],
  );
  // From 3 PM on Wednesday: 7 hours, two weekdays of 14, and a weekend of 12 each.
  assert.equal(plan.metrics.availableMinutes, (7 + 2 * 14 + 2 * 12) * 60);
});

test("as time passes, a plan's numbers cover what is still ahead", () => {
  const { input } = demoWeekMovedTo(WEEK);
  const settings = { ...input.settings, workRhythm: "early-bird" as const };
  const plan = buildPlan({ ...input, settings });
  // At 5:10 PM a block of exam study is running, and it ends at 6:30 PM.
  const now = Date.parse(at(WEDNESDAY, "17:10"));
  const from = Date.parse(at(WEDNESDAY, "18:30"));
  const running = plan.blocks.find((block) => Date.parse(block.startAt) < now && Date.parse(block.endAt) > now);
  const measured = planAsOf({ ...input, settings }, plan, now);
  assert.equal(running && Date.parse(running.endAt), from);

  // The free time ahead, counted slot by slot, with a fifth of each day kept open.
  const freeSlots = WEEK.dates.map((date) => {
    let free = 0;
    for (let slot = Date.parse(at(date, "00:00")); slot < Date.parse(at(date, "23:59")); slot += SLOT) {
      const covers = (item: { startAt: string; endAt: string }) =>
        slot >= Date.parse(item.startAt) && slot < Date.parse(item.endAt);
      if (slot >= from && input.availability.some(covers) && !input.fixedEvents.some(covers)) free += 1;
    }
    return free;
  });
  assert.deepEqual(freeSlots.slice(0, 2), [0, 0]);
  const minutesOf = (slots: number[]) => slots.reduce((sum, count) => sum + count * 15, 0);
  assert.equal(measured.metrics.availableMinutes, minutesOf(freeSlots));
  assert.equal(measured.metrics.reservedMinutes, minutesOf(freeSlots.map((free) => Math.ceil(free / 5))));
  assert.ok(measured.metrics.reservedMinutes < plan.metrics.reservedMinutes);

  // Blocks that have started no longer count against the student's rhythm.
  const isLate = (block: Plan["blocks"][number]) =>
    localMinuteOfDay((Date.parse(block.startAt) + Date.parse(block.endAt)) / 2, WEEK.timeZone) > 12 * 60;
  const late = plan.blocks.filter(isLate);
  const lateAhead = late.filter((block) => Date.parse(block.startAt) >= now);
  assert.ok(lateAhead.length > 0 && lateAhead.length < late.length);
  assert.deepEqual([plan.metrics.workRhythmViolations, measured.metrics.workRhythmViolations], [late.length, lateAhead.length]);
  const preference = measured.issues.find((issue) => issue.code === "soft-preference-violated");
  assert.ok(preference?.relatedIds.every((id) => Date.parse(plan.blocks.find((block) => block.id === id)!.startAt) >= now));

  // The plan is still the same plan: its blocks, its work and what is left out.
  const { feasibility, issues, metrics, ...rest } = plan;
  assert.deepEqual({ ...measured, feasibility, issues, metrics }, { ...rest, feasibility, issues, metrics });
  assert.equal(measured.metrics.scheduledMinutes, metrics.scheduledMinutes);
});

test("a clash that is over no longer needs attention", () => {
  const input = week([task("essay", 120)], [
    event("dentist", at(MONDAY, "10:00"), at(MONDAY, "12:00")),
    event("call", at(MONDAY, "11:00"), at(MONDAY, "11:30")),
  ]);
  const plan = buildPlan(input);
  const status = (time: string) => {
    const { feasibility, issues } = planAsOf(input, plan, Date.parse(at(MONDAY, time)));
    return [feasibility, issues.map((issue) => issue.code)];
  };
  assert.deepEqual(status("10:20"), ["infeasible", ["fixed-event-overlap"]]);
  assert.deepEqual(status("11:30"), ["feasible", []]);
});

test("the demo week, and a week that has not started, keep the numbers they were planned with", () => {
  const { fixedEvents, tasks, availability, settings } = createDemoScenario();
  const demo = { fixedEvents, tasks, availability, settings };
  const demoPlan = buildPlan(demo);
  assert.deepEqual(planAsOf(demo, demoPlan, Date.parse(at(WEDNESDAY, "15:07"))), demoPlan);
  const { input } = demoWeekMovedTo(WEEK);
  const plan = buildPlan(input);
  assert.deepEqual(planAsOf(input, plan, Date.parse(at(MONDAY, "08:00"))), plan);
});

test("a plan that was saved under an earlier rule gets today's verdict, also before its week begins", () => {
  // Work before 9 AM once put a week at risk. Now it is a note.
  const input = week([task("lab", 60, { deadlineAt: at(MONDAY, "09:00") })]);
  const plan = buildPlan(input);
  const [note] = plan.issues;
  const saved: Plan = { ...plan, feasibility: "at-risk", issues: [{ ...note, severity: "warning" }] };
  assert.deepEqual(planAsOf(input, saved, Date.parse(at(MONDAY, "07:00"))), plan);
});

test("the local plan of a moment is the one that the student has had, unless it no longer fits the week", () => {
  const input = week([
    task("project", 300, { priority: "should", deadlineAt: at(SATURDAY, "20:00") }),
    task("essay", 240, { deadlineAt: at(THURSDAY, "20:00") }),
    task("reading", 300, { priority: "should", deadlineAt: at(FRIDAY, "20:00") }),
  ]);
  const had = withLastBlockLater(input, buildPlan(input));
  const now = Date.parse(at(TUESDAY, "13:05"));
  const replanned = planAt(input, had, now);
  assert.notDeepEqual(placements(replanned), placements(had));
  assert.equal(localPlanFor(input, had, had, now), had);
  assert.deepEqual(localPlanFor(input, had, undefined, now), replanned);

  // An event now lies where the plan has work.
  const [last] = had.blocks.slice(-1);
  const busy = { ...input, fixedEvents: [event("trip", last.startAt, last.endAt)] };
  assert.deepEqual(localPlanFor(busy, had, had, now), planAt(busy, had, now));
  // A task has got longer.
  const longer = { ...input, tasks: input.tasks.map((item) => item.id === "essay" ? { ...item, estimatedMinutes: 300 } : item) };
  assert.deepEqual(localPlanFor(longer, had, had, now), planAt(longer, had, now));
});

test("a plan can take another's place as long as the same work has started in both", () => {
  const input = week([task("essay", 120), task("reading", 120)]);
  const plan = buildPlan(input);
  const [first, second] = plan.blocks;
  assert.deepEqual([first, second].map(({ startAt }) => localDate(startAt, WEEK.timeZone)), [MONDAY, TUESDAY]);
  // The other plan has the reading of Tuesday on Wednesday, and calls its blocks by other names.
  const other: Plan = {
    ...plan,
    blocks: [
      { ...first, id: "essay-claude-1", startAt: at(MONDAY, "09:00"), endAt: at(MONDAY, "11:00") },
      { ...second, id: "reading-claude-2", startAt: at(WEDNESDAY, "09:00"), endAt: at(WEDNESDAY, "11:00") },
    ],
  };
  const onTuesday = Date.parse(at(TUESDAY, "08:30"));
  assert.ok(haveSameStart(input, plan, other, onTuesday));
  assert.ok(!haveSameStart(input, plan, other, Date.parse(at(TUESDAY, "09:01"))));
  const rest = restOfWeek(input, plan, onTuesday);
  assert.deepEqual(blocksAhead(rest, plan), [second]);
  assert.deepEqual(blocksAhead(rest, other).map(({ id }) => id), ["reading-claude-2"]);

  // On screen is the other plan. By Tuesday noon its reading has not started, so it must be planned again.
  const noon = Date.parse(at(TUESDAY, "12:00"));
  assert.deepEqual(localPlanFor(input, other, plan, noon), planRest(restOfWeek(input, other, noon)));
});

test("after the week nothing is planned, and work that never started is named", () => {
  const input = week([task("essay", 240), task("thesis", 80 * 60, { priority: "should" })]);
  const plan = buildPlan(input);
  const after = planAt(input, plan, Date.parse(at("2026-12-28", "09:00")));
  assert.deepEqual(placements(after), placements(plan));
  assert.deepEqual(
    after.unscheduled.map((work) => [work.taskId, work.remainingMinutes]),
    [["thesis", 80 * 60 - minutes(plan, "thesis")]],
  );
  assert.equal(after.metrics.availableMinutes, 0);
  assert.deepEqual(planAsOf(input, plan, Date.parse(at("2026-12-28", "09:00"))).metrics, after.metrics);
});

test("a plan without a finished task's blocks is another plan", () => {
  const essay = task("essay", 120, { deadlineAt: at(MONDAY, "22:00") });
  const reading = task("reading", 120, { earliestStartAt: at(FRIDAY, "08:00") });
  const plan = buildPlan(week([essay, reading]));
  const now = Date.parse(at(WEDNESDAY, "12:00"));
  const kept = planAt(week([essay, reading]), plan, now);
  const deleted = planAt(week([reading]), plan, now);
  // What is left to plan is the same, so only the started work tells them apart.
  assert.deepEqual(placements(deleted), placements(kept, now));
  assert.notEqual(deleted.id, kept.id);
  assert.notEqual(deleted.inputFingerprint, kept.inputFingerprint);
});
