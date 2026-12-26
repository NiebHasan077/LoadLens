import assert from "node:assert/strict";
import test from "node:test";
import { prepareClaudeSchedule } from "../lib/loadlens/claude-schedule.ts";
import { isNearestFound } from "../lib/loadlens/nearest-plan.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, PlannableWish, ScheduledTaskBlock, SchedulingInput } from "../lib/loadlens/types.ts";
import { weighWishes } from "../lib/loadlens/wishes.ts";
import { at, event, MONDAY, task, TUESDAY, week } from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { validSchedule, wishEntry } from "./helpers/schedule-reply.ts";

type Block = [taskId: string, date: string, from: string, to: string];

const NOTHING_AFTER_EIGHT: PlannableWish = { words: "nothing after 8 PM", kind: "not-after", dates: null, time: "20:00" };
const DUE_MONDAY = { deadlineAt: at(MONDAY, "22:00") };
const DUE_TUESDAY = { deadlineAt: at(TUESDAY, "22:00") };
const UNDIVIDED = { splitting: { allowed: false } } as const;

/** What LoadLens says of a plan for the whole week, with the blocks that a test names. */
function isNearest(input: SchedulingInput, wishes: PlannableWish[], ...blocks: Block[]) {
  return isNearestFound(
    { input, started: [] },
    blocks.map(([taskId, date, from, to], index): ScheduledTaskBlock =>
      ({ id: `${taskId}-${index}`, taskId, startAt: at(date, from), endAt: at(date, to) })),
    wishes,
  );
}

/** A week with these tasks in which Monday is free only from a time on, until 10 PM. */
function freeFrom(time: string, ...tasks: FlexibleTask[]) {
  return week(tasks, [event("trip", at(MONDAY, "08:00"), at(MONDAY, time))]);
}

test("no plan comes closer when the work has no better time before its deadline", () => {
  const lab = task("lab", 120, DUE_MONDAY);
  const late: Block = ["lab", MONDAY, "20:00", "22:00"];
  assert.equal(isNearest(freeFrom("20:00", lab), [NOTHING_AFTER_EIGHT], late), true);
  assert.equal(isNearest(freeFrom("18:00", lab), [NOTHING_AFTER_EIGHT], late), false);
  assert.equal(isNearest(freeFrom("20:00", task("lab", 120, DUE_TUESDAY)), [NOTHING_AFTER_EIGHT], late), false);
  // Half of it fits before 8 PM, whether or not the work can be divided.
  for (const changes of [{}, UNDIVIDED]) {
    const input = freeFrom("19:00", { ...lab, ...changes });
    assert.equal(isNearest(input, [NOTHING_AFTER_EIGHT], ["lab", MONDAY, "19:00", "21:00"]), true);
    assert.equal(isNearest(input, [NOTHING_AFTER_EIGHT], late), false);
  }
  // A plan that meets the wishes needs no such words.
  assert.equal(isNearest(freeFrom("18:00", lab), [NOTHING_AFTER_EIGHT], ["lab", MONDAY, "18:00", "20:00"]), false);
});

test("a plan comes closer when other work can make room", () => {
  const plan: Block[] = [["essay", MONDAY, "18:00", "20:00"], ["lab", MONDAY, "20:00", "22:00"]];
  const lab = task("lab", 120, DUE_MONDAY);
  const isNearestWith = (changes: Partial<FlexibleTask>) =>
    isNearest(freeFrom("18:00", lab, task("essay", 120, changes)), [NOTHING_AFTER_EIGHT], ...plan);
  assert.equal(isNearestWith({}), false);
  assert.equal(isNearestWith(DUE_MONDAY), true);
  // Only the work that the plan holds needs a place, not what it has left out.
  const input = freeFrom("18:00", { ...lab, estimatedMinutes: 240 }, task("essay", 120));
  assert.equal(isNearest(input, [NOTHING_AFTER_EIGHT], ...plan), false);
});

test("the work with the least room gets it first, whatever its priority", () => {
  // Only the quiz has to be on Monday afternoon. The scheduler would put the must-do essay there.
  const input = week([
    task("essay", 120, { earliestStartAt: at(MONDAY, "12:00"), ...DUE_TUESDAY, ...UNDIVIDED }),
    task("quiz", 120, { priority: "should", ...DUE_MONDAY }),
  ], [
    event("morning", at(MONDAY, "08:00"), at(MONDAY, "09:00")),
    event("noon", at(MONDAY, "11:00"), at(MONDAY, "13:00")),
    event("evening", at(MONDAY, "15:00"), at(MONDAY, "22:00")),
    event("trip", at(TUESDAY, "08:00"), at(TUESDAY, "18:00")),
    event("concert", at(TUESDAY, "20:00"), at(TUESDAY, "22:00")),
  ]);
  const plan: Block[] = [["quiz", MONDAY, "09:00", "11:00"], ["essay", MONDAY, "13:00", "15:00"]];
  const isNearestFor = (partOfDay: "afternoon" | "evening") =>
    isNearest(input, [{ words: `the quiz in the ${partOfDay}`, kind: "task-time", taskId: "quiz", partOfDay }], ...plan);
  assert.equal(isNearestFor("afternoon"), false);
  assert.equal(isNearestFor("evening"), true);
});

test("only must-do work comes closer by the protected reserve", () => {
  const busy = [
    event("trip", at(MONDAY, "08:00"), at(MONDAY, "20:00")),
    event("before", at(TUESDAY, "08:00"), at(TUESDAY, "18:00")),
    event("after", at(TUESDAY, "19:00"), at(TUESDAY, "22:00")),
  ];
  // The hour on Tuesday is free, and a part of it is the reserve of that day.
  const isNearestAs = (priority: "must" | "should") => isNearest(
    week([task("quiz", 60, { priority, ...DUE_TUESDAY })], busy),
    [NOTHING_AFTER_EIGHT],
    ["quiz", MONDAY, "20:00", "21:00"],
  );
  assert.equal(isNearestAs("should"), true);
  assert.equal(isNearestAs("must"), false);
});

test("a light day keeps room for an hour of work", () => {
  const light: PlannableWish = { words: "Monday light", kind: "light-day", dates: [MONDAY] };
  const plan: Block = ["lab", MONDAY, "09:00", "11:00"];
  assert.equal(isNearest(week([task("lab", 120, DUE_MONDAY)]), [light], plan), true);
  assert.equal(isNearest(week([task("lab", 120, DUE_TUESDAY)]), [light], plan), false);
  assert.equal(isNearest(week([task("lab", 120, DUE_MONDAY)]), [{ ...light, dates: null }], plan), true);
  assert.equal(isNearest(week([task("lab", 60, DUE_MONDAY)]), [light], ["lab", MONDAY, "09:00", "10:00"]), false);
  // The other days hold as much as ever.
  assert.equal(isNearest(week([task("lab", 240, DUE_TUESDAY)]), [light], plan, ["lab", TUESDAY, "09:00", "11:00"]), false);
  // Two tasks share the hour.
  for (const priority of ["must", "should"] as const) {
    const input = week(["lab", "quiz"].map((id) => task(id, 60, { priority, ...DUE_MONDAY })));
    assert.equal(isNearest(input, [light], ["lab", MONDAY, "09:00", "10:00"], ["quiz", MONDAY, "10:00", "11:00"]), true);
  }
});

test("work that two wishes are against counts once", () => {
  const free: PlannableWish = { words: "Monday free", kind: "free-day", dates: [MONDAY] };
  const input = freeFrom("20:00", task("lab", 120, DUE_MONDAY));
  assert.equal(isNearest(input, [free, NOTHING_AFTER_EIGHT], ["lab", MONDAY, "20:00", "22:00"]), true);
});

test("a time between two quarter hours keeps the whole quarter hour free", () => {
  const wish: PlannableWish = { ...NOTHING_AFTER_EIGHT, time: "19:50" };
  const lab = task("lab", 60, DUE_MONDAY);
  const plan: Block = ["lab", MONDAY, "19:00", "20:00"];
  assert.equal(isNearest(freeFrom("19:00", lab), [wish], plan), true);
  assert.equal(isNearest(freeFrom("18:45", lab), [wish], plan), false);
});

test("where LoadLens finds no closer plan, no block of an AI plan could have made one", () => {
  let nearest = 0;
  let others = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    const input = generatedWeek(seed);
    const local = buildPlan(input);
    if (local.feasibility === "infeasible" || local.blocks.length === 0) continue;
    const random = seeded(seed);
    const pick = <Item>(items: readonly Item[]) => items[Math.floor(random() * items.length)];
    const [hours, part] = [pick(["not-before", "not-after"] as const), pick(["morning", "afternoon", "evening"] as const)];
    const words = "my wish";
    const { taskId } = pick(local.blocks);
    const wish: PlannableWish = random() < 0.5
      ? { words, kind: hours, dates: null, time: hours === "not-before" ? "11:00" : "17:00" }
      : { words, kind: "task-time", taskId, partOfDay: part };
    const minutesOf = (blocks: ScheduledTaskBlock[]) =>
      weighWishes([wish], blocks, local.blocks, input.settings.timezone)[0].minutes;
    const against = minutesOf(local.blocks);
    if (against === 0) continue;
    if (!isNearestFound({ input, started: [] }, local.blocks, [wish])) {
      others += 1;
      continue;
    }
    nearest += 1;
    const prepared = prepareClaudeSchedule(input, { wishes: words });
    assert.ok(prepared.feasible);
    const wishes = [wishEntry(words, wish.kind, wish)];
    const { placements } = validSchedule(input);
    const starts = new Map(prepared.context.tasks.flatMap(({ requiredBlocks }) =>
      requiredBlocks.map(({ candidateStartAts, id }) => [id, candidateStartAts])));
    placements.forEach((moved, index) => {
      for (const startAt of starts.get(moved.blockId) ?? []) {
        let blocks: ScheduledTaskBlock[];
        try {
          ({ blocks } = prepared.validate({ wishes, placements: placements.with(index, { ...moved, startAt }) }));
        } catch {
          continue;
        }
        assert.ok(minutesOf(blocks) >= against, `seed ${seed}: ${moved.blockId} at ${startAt}`);
      }
    });
  }
  assert.ok(nearest >= 5 && others >= 5, `${nearest} and ${others} plans`);
});
