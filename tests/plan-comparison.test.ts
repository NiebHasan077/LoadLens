import assert from "node:assert/strict";
import test from "node:test";
import { prepareClaudeSchedule } from "../lib/loadlens/claude-schedule.ts";
import { groupBy } from "../lib/loadlens/group-by.ts";
import { comparePlans } from "../lib/loadlens/plan-comparison.ts";
import { planAsOf, planAt } from "../lib/loadlens/replan.ts";
import { buildPlan, measurePlan } from "../lib/loadlens/scheduler.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput, Wish } from "../lib/loadlens/types.ts";
import {
  at,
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
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { validSchedule } from "./helpers/schedule-reply.ts";

type Times = [startAt: string, endAt: string];

/** The plan with these blocks in place of its own, by the task that they belong to. */
function withBlocks(input: SchedulingInput, plan: Plan, times: Record<string, Times[]>): Plan {
  const blocks = Object.entries(times)
    .flatMap(([taskId, own]) => own.map(([startAt, endAt], index): ScheduledTaskBlock =>
      ({ id: `${taskId}-ai-${index}`, taskId, startAt, endAt })))
    .sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));
  return { ...plan, blocks, ...measurePlan(input, { blocks, unscheduled: plan.unscheduled }) };
}

/** Each task's blocks in the plan, as local times that a test can name. */
function timesIn(plan: Plan) {
  return Object.fromEntries([...groupBy(plan.blocks, ({ taskId }) => taskId)]
    .map(([taskId, blocks]) => [taskId, blocks.map(({ startAt }) => new Date(startAt).toISOString())]));
}

function utc(date: string, time: string) {
  return new Date(at(date, time)).toISOString();
}

const hour = (date: string, from: string, to: string): Times => [at(date, from), at(date, to)];

test("the local scheduler's own placements, given back by the AI, move nothing", () => {
  const input = week([task("essay", 240), task("reading", 90, { priority: "should" })]);
  const prepared = prepareClaudeSchedule(input);
  assert.ok(prepared.feasible);
  const { localPlan, moves } = comparePlans(input, prepared.validate(validSchedule(input)));
  assert.deepEqual(moves, []);
  assert.deepEqual(localPlan, buildPlan(input));
});

test("a block at another time is a move, with its task, its length and both times", () => {
  const input = week([task("essay", 60), task("reading", 90, { title: "Read chapter 4" })]);
  const local = buildPlan(input);
  assert.deepEqual(timesIn(local), { essay: [utc(MONDAY, "09:00")], reading: [utc(TUESDAY, "09:00")] });

  const plan = withBlocks(input, local, {
    essay: [hour(MONDAY, "09:00", "10:00")],
    reading: [hour(WEDNESDAY, "13:00", "14:30")],
  });
  const { moves } = comparePlans(input, plan);
  assert.deepEqual(
    moves.map(({ block, from, minutes, title }) => ({ from, id: block.id, minutes, startAt: block.startAt, title })),
    [{ from: utc(TUESDAY, "09:00"), id: "reading-ai-0", minutes: 90, startAt: at(WEDNESDAY, "13:00"), title: "Read chapter 4" }],
  );
});

test("moves come in the order of the AI plan's times", () => {
  const input = week([task("a", 60), task("b", 60), task("c", 60)]);
  const plan = withBlocks(input, buildPlan(input), {
    a: [hour(FRIDAY, "10:00", "11:00")],
    b: [hour(WEDNESDAY, "15:00", "16:00")],
    c: [hour(THURSDAY, "11:00", "12:00")],
  });
  assert.deepEqual(comparePlans(input, plan).moves.map(({ block }) => block.taskId), ["b", "c", "a"]);
});

test("two blocks of one task that change places are no move, and blocks keep the partner of their own length", () => {
  const input = week([task("essay", 180)]);
  const local = buildPlan(input);
  assert.deepEqual(
    local.blocks.map(({ endAt, startAt }) => [startAt, endAt]),
    [[utc(MONDAY, "09:00"), utc(MONDAY, "11:00")], [utc(TUESDAY, "09:00"), utc(TUESDAY, "10:00")]],
  );
  const swapped = { ...local, blocks: local.blocks.map((block, index) => ({ ...block, id: local.blocks[1 - index].id })) };
  assert.deepEqual(comparePlans(input, swapped).moves, []);

  // The hour now comes first, and it is still the hour that was on Tuesday.
  const plan = withBlocks(input, local, {
    essay: [hour(WEDNESDAY, "09:00", "10:00"), hour(THURSDAY, "09:00", "11:00")],
  });
  assert.deepEqual(
    comparePlans(input, plan).moves.map(({ from, minutes }) => [minutes, from]),
    [[60, utc(TUESDAY, "09:00")], [120, utc(MONDAY, "09:00")]],
  );
});

test("where the local plan divides a task's work differently, a move says no time that it came from", () => {
  // As when a task has lost some of its work since the plan was made.
  const input = week([task("essay", 120)]);
  const plan = withBlocks(input, buildPlan(input), {
    essay: [hour(MONDAY, "09:00", "10:00"), hour(WEDNESDAY, "09:00", "10:00")],
  });
  assert.deepEqual(
    comparePlans(input, plan).moves.map(({ effects, from }) => [from, effects]),
    [[null, []], [null, []]],
  );
});

test("a move says what it does to the preferred hours", () => {
  const input = week([task("quiz", 60)]);
  const local = buildPlan(input);
  assert.deepEqual(timesIn(local), { quiz: [utc(MONDAY, "09:00")] });
  const early = (date: string) => withBlocks(input, local, { quiz: [hour(date, "08:00", "09:00")] });
  const effects = (plan: Plan, had: Plan) => comparePlans(input, plan, had).moves.map((move) => move.effects);
  assert.deepEqual(effects(early(MONDAY), local), [["out-of-preferred-hours"]]);
  assert.deepEqual(effects(early(TUESDAY), local), [["off-busiest-day", "out-of-preferred-hours"]]);
  assert.deepEqual(effects(local, early(MONDAY)), [["into-preferred-hours"]]);
});

test("a move says what it does to the work rhythm, and nothing for a flexible one", () => {
  const early = (input: SchedulingInput): SchedulingInput =>
    ({ ...input, settings: { ...input.settings, workRhythm: "early-bird" } });
  const input = early(week(
    [task("a", 120, { earliestStartAt: at(TUESDAY, "08:00"), deadlineAt: at(TUESDAY, "20:00") }),
      task("quiz", 60, { deadlineAt: at(TUESDAY, "22:00") })],
    [event("trip", at(MONDAY, "08:00"), at(MONDAY, "15:00"))],
  ));
  const local = buildPlan(input);
  assert.deepEqual(timesIn(local).quiz, [utc(MONDAY, "15:00")]);
  const into = withBlocks(input, local, {
    a: [[local.blocks[1].startAt, local.blocks[1].endAt]],
    quiz: [hour(TUESDAY, "11:00", "12:00")],
  });
  assert.deepEqual(comparePlans(input, into).moves.map(({ effects }) => effects), [["into-work-rhythm"]]);

  const free = week([task("quiz", 60), task("essay", 60)]);
  const quizLater = { essay: [hour(MONDAY, "09:00", "10:00")], quiz: [hour(TUESDAY, "14:00", "15:00")] };
  const outOf = (week: SchedulingInput) =>
    comparePlans(week, withBlocks(week, buildPlan(week), quizLater)).moves.map(({ effects }) => effects);
  assert.deepEqual(outOf(early(free)), [["out-of-work-rhythm"]]);
  assert.deepEqual(outOf(free), [["later"]]);
});

test("a move off a busiest day says so only when that day gets lighter", () => {
  // The hour takes its place on Monday before the task that can only be done there.
  const input = week([
    task("hour", 60, { deadlineAt: at(TUESDAY, "22:00") }),
    task("lab", 120, { deadlineAt: at(MONDAY, "22:00"), priority: "should", splitting: { allowed: false } }),
  ]);
  const local = buildPlan(input);
  assert.equal(local.metrics.peakDailyFlexibleMinutes, 180);
  const [lab] = local.blocks.filter(({ taskId }) => taskId === "lab");
  const labTimes: Times = [lab.startAt, lab.endAt];
  const lighter = comparePlans(input, withBlocks(input, local, { hour: [hour(TUESDAY, "13:00", "14:00")], lab: [labTimes] }));
  assert.deepEqual(lighter.busiestDays, [MONDAY]);
  assert.deepEqual(lighter.moves.map(({ effects }) => effects), [["off-busiest-day"]]);

  const sameDay = comparePlans(input, withBlocks(input, local, { hour: [hour(MONDAY, "16:00", "17:00")], lab: [labTimes] }));
  assert.deepEqual(sameDay.moves.map(({ effects }) => effects), [["later"]]);

  // Monday gets lighter, by the hour that leaves it and not by the lab that stays there.
  const both = comparePlans(input, withBlocks(input, local, {
    hour: [hour(TUESDAY, "13:00", "14:00")],
    lab: [hour(MONDAY, "15:00", "17:00")],
  }));
  assert.deepEqual(both.moves.map(({ block, effects }) => [block.taskId, effects]), [["lab", ["later"]], ["hour", ["off-busiest-day"]]]);

  // Two tasks change days, so each day holds as much as before.
  const two = week([task("a", 60), task("b", 60)]);
  const changed = comparePlans(two, withBlocks(two, buildPlan(two), {
    a: [hour(TUESDAY, "09:00", "10:00")],
    b: [hour(MONDAY, "09:00", "10:00")],
  }));
  assert.deepEqual(changed.busiestDays, [MONDAY, TUESDAY]);
  assert.deepEqual(changed.moves.map(({ block, effects }) => [block.taskId, effects]), [["b", ["sooner"]], ["a", ["later"]]]);
});

test("each wish is weighed in both plans, and a move says which wishes it helps or goes against", () => {
  const input = week([
    task("essay", 60),
    task("reading", 60),
    task("quiz", 60, { title: "Practice quiz" }),
  ]);
  const local = buildPlan(input);
  assert.deepEqual(timesIn(local), {
    essay: [utc(MONDAY, "09:00")],
    quiz: [utc(TUESDAY, "09:00")],
    reading: [utc(WEDNESDAY, "09:00")],
  });
  const read: Wish[] = [
    { words: "Wednesday free", kind: "free-day", dates: [WEDNESDAY] },
    { words: "nothing after 6", kind: "not-after", dates: null, time: "18:00" },
    { words: "the quiz in the evening", kind: "task-time", taskId: "quiz", partOfDay: "evening" },
    { words: "before the holidays", kind: "other" },
    { words: "Friday free", kind: "free-day", dates: [FRIDAY] },
  ];
  const plan = {
    ...withBlocks(input, local, {
      essay: [hour(MONDAY, "10:00", "11:00")],
      quiz: [hour(TUESDAY, "17:00", "18:00")],
      reading: [hour(THURSDAY, "17:30", "18:30")],
    }),
    wishes: { inWords: "…", read },
  };
  const { moves, wishes } = comparePlans(input, plan);
  assert.deepEqual(wishes, [
    { words: "Wednesday free", reading: "No work on Wednesday", minutes: 0, localMinutes: 60 },
    { words: "nothing after 6", reading: "No work after 6:00 PM", minutes: 30, localMinutes: 0 },
    { words: "the quiz in the evening", reading: "Practice quiz after 5 PM", minutes: 0, localMinutes: 60 },
    { words: "Friday free", reading: "No work on Friday", minutes: 0, localMinutes: 0 },
  ]);
  assert.deepEqual(moves.map(({ block, effects, wishes: touched }) => [block.taskId, touched, effects]), [
    ["essay", [], ["later"]],
    ["quiz", [{ words: "the quiz in the evening", isHelped: true }], []],
    ["reading", [
      { words: "Wednesday free", isHelped: true },
      { words: "nothing after 6", isHelped: false },
    ], ["off-busiest-day"]],
  ]);
});

test("a move helps a wish only when the plan is nearer to it, and goes against one only when it is not met", () => {
  const input = week([task("essay", 60), task("quiz", 60), task("reading", 60)]);
  const local = buildPlan(input);
  const [essay, quiz] = ["essay", "quiz"].map((id) => local.blocks.filter(({ taskId }) => taskId === id));
  // The essay and the quiz change places, so the days hold as much work as before.
  const swapped = withBlocks(input, local, {
    essay: quiz.map(({ endAt, startAt }) => [startAt, endAt]),
    quiz: essay.map(({ endAt, startAt }) => [startAt, endAt]),
  });
  const wishesWith = (kind: "free-day" | "light-day") => {
    const read: Wish[] = [{ words: "Monday", kind, dates: [MONDAY] }];
    const { moves } = comparePlans(input, { ...swapped, wishes: { inWords: "Monday", read } });
    return Object.fromEntries(moves.map(({ block, wishes }) => [block.taskId, wishes]));
  };
  assert.deepEqual(wishesWith("free-day"), { essay: [], quiz: [{ words: "Monday", isHelped: false }] });
  assert.deepEqual(wishesWith("light-day"), { essay: [], quiz: [] });
});

test("a plan without wishes says nothing about any", () => {
  const input = week([task("essay", 60)]);
  const local = buildPlan(input);
  const moved = withBlocks(input, local, { essay: [hour(TUESDAY, "09:00", "10:00")] });
  const { moves, wishes } = comparePlans(input, moved);
  assert.deepEqual(wishes, []);
  assert.deepEqual(moves[0].wishes, []);
});

test("a plan made midweek is held against the local plan of that moment, without what had started", () => {
  const input = week([
    task("lab", 240, { deadlineAt: at(MONDAY, "22:00") }),
    task("essay", 120),
    task("quiz", 60, { earliestStartAt: at(THURSDAY, "08:00") }),
  ]);
  const wednesday = Date.parse(at(WEDNESDAY, "12:05"));
  const local = planAt(input, buildPlan(input), wednesday);
  const started = local.blocks.filter(({ startAt }) => Date.parse(startAt) < wednesday);
  assert.ok(started.length > 0);
  const quiz = local.blocks.find(({ taskId }) => taskId === "quiz");
  assert.ok(quiz);

  const moved = { ...quiz, id: "quiz-ai-0", startAt: at(FRIDAY, "15:00"), endAt: at(FRIDAY, "16:00") };
  const read: Wish[] = [
    { words: "Monday free", kind: "free-day", dates: [MONDAY] },
    { words: "Thursday free", kind: "free-day", dates: [THURSDAY] },
  ];
  const plan = {
    ...local,
    blocks: local.blocks.map((block) => block === quiz ? moved : block),
    wishes: { inWords: "…", read },
  };
  const { busiestDays, localPlan, moves, wishes } = comparePlans(input, plan);
  assert.deepEqual(localPlan, local);
  assert.deepEqual(moves.map(({ block, from }) => [block.id, from]), [["quiz-ai-0", quiz.startAt]]);
  // Monday held the most work, but nobody can take any of it off that day now.
  assert.equal(busiestDays.includes(MONDAY), false);
  assert.deepEqual(wishes.map(({ localMinutes, minutes, words }) => [words, minutes, localMinutes]), [
    ["Monday free", 0, 0],
    ["Thursday free", 0, 60],
  ]);
});

test("a plan that misses a wish says when LoadLens finds none that comes closer, for what was left of the week", () => {
  const input = week(
    [task("lab", 120, { deadlineAt: at(WEDNESDAY, "22:00") })],
    [event("shift", at(WEDNESDAY, "08:00"), at(WEDNESDAY, "20:00"))],
  );
  const late = withBlocks(input, buildPlan(input), { lab: [hour(WEDNESDAY, "20:00", "22:00")] });
  const wish: Wish = { words: "nothing after 8", kind: "not-after", dates: null, time: "20:00" };
  const isNearest = (generatedAt: string, ...read: Wish[]) =>
    comparePlans(input, { ...late, generatedAt, wishes: { inWords: "…", read } }).isNearest;
  // On Monday the lab still had two free days before it. On Wednesday it had this evening.
  assert.equal(isNearest(at(MONDAY, "08:00"), wish), false);
  assert.equal(isNearest(at(WEDNESDAY, "12:00"), wish), true);
  assert.equal(isNearest(at(WEDNESDAY, "12:00"), { ...wish, time: "22:00" }), false);
  assert.equal(isNearest(at(WEDNESDAY, "12:00"), { words: "be kind", kind: "other" }), false);
  assert.equal(comparePlans(input, { ...late, generatedAt: at(WEDNESDAY, "12:00") }).isNearest, false);

  // Half of the lab was done by then, and the essay can make room for the other half.
  const divided = week(
    [task("lab", 240, { deadlineAt: at(WEDNESDAY, "22:00") }), task("essay", 120)],
    [event("shift", at(WEDNESDAY, "08:00"), at(WEDNESDAY, "18:00"))],
  );
  const plan = withBlocks(divided, buildPlan(divided), {
    lab: [hour(MONDAY, "09:00", "11:00"), hour(WEDNESDAY, "20:00", "22:00")],
    essay: [hour(WEDNESDAY, "18:00", "20:00")],
  });
  assert.equal(comparePlans(divided, {
    ...plan,
    generatedAt: at(WEDNESDAY, "12:00"),
    wishes: { inWords: "…", read: [wish] },
  }).isNearest, false);
});

test("an AI plan is held against the plan that it took the place of, also where the scheduler would now make another", () => {
  const input = week([
    task("project", 300, { priority: "should", deadlineAt: at(SATURDAY, "20:00") }),
    task("essay", 240, { deadlineAt: at(THURSDAY, "20:00") }),
    task("reading", 300, { priority: "should", deadlineAt: at(FRIDAY, "20:00") }),
  ]);
  const had = withLastBlockLater(input, buildPlan(input));
  const now = Date.parse(at(TUESDAY, "13:05"));
  const replanned = planAt(input, had, now);
  assert.notDeepEqual(timesIn(replanned), timesIn(had));

  // The AI has left every block where it was.
  const plan = { ...replanned, blocks: had.blocks };
  const { localPlan, moves } = comparePlans(input, plan, had);
  assert.deepEqual(moves, []);
  assert.deepEqual(localPlan, planAsOf(input, had, now));
  // An AI plan from before LoadLens kept that plan is held against a new one.
  assert.deepEqual(comparePlans(input, plan).localPlan, replanned);
  assert.ok(comparePlans(input, plan).moves.length > 0);
});

test("the moves turn the local plan into the AI plan, whatever the week", () => {
  let moved = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const input = generatedWeek(seed);
    const prepared = prepareClaudeSchedule(input);
    if (!prepared.feasible) continue;
    const random = seeded(seed);
    const pick = <Item>(items: Item[]) => items[Math.floor(random() * items.length)];
    const required = prepared.context.tasks.flatMap((entry) => entry.requiredBlocks);
    const { placements } = validSchedule(input);
    for (let attempt = 0; attempt < 6 && placements.length > 0; attempt += 1) {
      const other = structuredClone(placements);
      const changed = pick(other);
      changed.startAt = pick(required.find(({ id }) => id === changed.blockId)?.candidateStartAts ?? []);
      let plan: Plan;
      try {
        plan = prepared.validate({ wishes: [], placements: other });
      } catch {
        continue;
      }
      const { localPlan, moves } = comparePlans(input, plan);
      moved += moves.length;
      const key = (block: Pick<ScheduledTaskBlock, "endAt" | "startAt" | "taskId">) =>
        `${block.taskId} ${Date.parse(block.startAt)} ${Date.parse(block.endAt)}`;
      const blocks = localPlan.blocks.map(key);
      for (const { block, from, minutes } of moves) {
        assert.ok(from, `seed ${seed}`);
        const endAt = new Date(Date.parse(from) + minutes * 60_000).toISOString();
        const index = blocks.indexOf(key({ endAt, startAt: from, taskId: block.taskId }));
        assert.notEqual(index, -1, `seed ${seed}: no such block in the local plan`);
        blocks[index] = key(block);
      }
      assert.deepEqual(blocks.sort(), plan.blocks.map(key).sort(), `seed ${seed}`);
    }
  }
  assert.ok(moved > 60, `only ${moved} blocks moved`);
});
