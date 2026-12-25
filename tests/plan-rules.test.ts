import assert from "node:assert/strict";
import test from "node:test";
import { firstMisplaced, isPlanOf } from "../lib/loadlens/plan-rules.ts";
import { planRest, restOfWeek } from "../lib/loadlens/replan.ts";
import { buildPlan, buildSlots } from "../lib/loadlens/scheduler.ts";
import { at, event, MONDAY, task, TUESDAY, WEDNESDAY, week } from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";

const INPUT = week(
  [
    task("essay", 240, { earliestStartAt: at(MONDAY, "10:00"), deadlineAt: at(TUESDAY, "18:00") }),
    task("quiz", 60, { splitting: { allowed: false } }),
  ],
  [event("class", at(TUESDAY, "09:00"), at(TUESDAY, "10:00"))],
);

function block(taskId: string, date: string, from: string, to: string) {
  return { taskId, startAt: at(date, from), endAt: at(date, to) };
}

const ESSAY = block("essay", MONDAY, "10:00", "12:00");

test("the first block that breaks a rule is named with that rule", () => {
  const cases = [
    ["known-task", block("thesis", TUESDAY, "10:00", "12:00")],
    ["scheduling-window", block("essay", MONDAY, "09:00", "11:00")],
    ["scheduling-window", block("essay", TUESDAY, "17:00", "19:00")],
    ["block-size", block("essay", TUESDAY, "10:00", "12:15")],
    // A task that is not to be split is one block.
    ["block-size", block("quiz", TUESDAY, "10:00", "10:30")],
    ["free-time", block("essay", TUESDAY, "08:00", "09:15")],
    ["free-time", block("quiz", WEDNESDAY, "22:30", "23:30")],
  ] as const;
  for (const [rule, wrong] of cases) {
    const later = block("quiz", WEDNESDAY, "01:00", "02:00");
    const misplaced = firstMisplaced(INPUT, [wrong, later], buildSlots(INPUT));
    assert.deepEqual(misplaced, { block: wrong, previous: undefined, rule }, JSON.stringify(wrong));
  }

  const inTheWay = block("quiz", MONDAY, "11:45", "12:45");
  assert.deepEqual(
    firstMisplaced(INPUT, [ESSAY, inTheWay], buildSlots(INPUT)),
    { block: inTheWay, previous: ESSAY, rule: "no-overlap" },
  );
  const after = block("quiz", MONDAY, "12:00", "13:00");
  assert.equal(firstMisplaced(INPUT, [ESSAY, after], buildSlots(INPUT)), null);
});

test("a plan of a week holds all of its work, in blocks that keep the rules or as work without a place", () => {
  const rest = block("essay", TUESDAY, "10:00", "12:00");
  const quiz = block("quiz", TUESDAY, "13:00", "14:00");
  const left = (taskId: string, remainingMinutes: number) =>
    ({ taskId, remainingMinutes, reason: "no-capacity-before-deadline" as const });
  assert.ok(isPlanOf(INPUT, { blocks: [quiz, rest, ESSAY], unscheduled: [] }), "in any order");
  assert.ok(isPlanOf(INPUT, { blocks: [ESSAY, quiz], unscheduled: [left("essay", 120)] }));
  assert.ok(isPlanOf(week([]), { blocks: [], unscheduled: [] }));

  const wrong = {
    "work is missing": { blocks: [ESSAY, quiz], unscheduled: [] },
    "a task is missing": { blocks: [ESSAY, rest], unscheduled: [] },
    "work is there twice": { blocks: [ESSAY, rest, quiz], unscheduled: [left("essay", 60)] },
    "work of an unknown task has no place": { blocks: [ESSAY, rest, quiz], unscheduled: [left("thesis", 60)] },
    "a block is of an unknown task": { blocks: [ESSAY, rest, quiz, block("thesis", WEDNESDAY, "10:00", "11:00")], unscheduled: [] },
    "two blocks overlap that do not follow each other in the list": {
      blocks: [ESSAY, rest, block("quiz", MONDAY, "11:00", "12:00")],
      unscheduled: [],
    },
  };
  for (const [name, plan] of Object.entries(wrong)) assert.ok(!isPlanOf(INPUT, plan), name);
});

test("whatever the week and the moment, a plan of the scheduler is one, and what is left of it too", () => {
  for (let seed = 1; seed <= 60; seed += 1) {
    const input = generatedWeek(seed);
    const plan = buildPlan(input);
    assert.ok(isPlanOf(input, plan), `seed ${seed}`);
    if (plan.blocks.length === 0) continue;
    const random = seeded(seed);
    const [from, to] = [input.settings.horizonStartAt, input.settings.horizonEndAt].map((time) => Date.parse(time));
    const now = from + Math.floor(random() * (to - from));
    const rest = restOfWeek(input, plan, now);
    const { blocks, unscheduled } = planRest(rest);
    const label = `seed ${seed} at ${new Date(now).toISOString()}`;
    assert.ok(isPlanOf(rest.input, { blocks: blocks.slice(rest.started.length), unscheduled }), label);
  }
});
