import assert from "node:assert/strict";
import test from "node:test";
import { buildClaudePlanningContext } from "../lib/loadlens/planning-context.ts";
import type { PlannerWeek } from "../lib/loadlens/planner-week.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask } from "../lib/loadlens/types.ts";
import { weekDates, zonedIso } from "../lib/loadlens/zoned-time.ts";
import { asLocalTimes, demoWeekMovedTo } from "./helpers/moved-week.ts";

const CHICAGO = "America/Chicago";
const ORDINARY: PlannerWeek = { dates: weekDates("2026-09-14"), timeZone: CHICAGO };

/** The demo week in another week, with work for the Sunday on which clocks change. */
function weekWithSundayWork(week: PlannerWeek) {
  const { input } = demoWeekMovedTo(week);
  const sunday = week.dates[6];
  const task = (id: string, estimatedMinutes: number, from: string, until: string): FlexibleTask => ({
    id,
    title: id,
    earliestStartAt: zonedIso(sunday, from, week.timeZone),
    deadlineAt: zonedIso(sunday, until, week.timeZone),
    estimatedMinutes,
    priority: "must",
    splitting: { allowed: false },
    source: { kind: "manual", label: "Student entered" },
    estimateConfirmed: true,
  });
  // The morning task fits only from the first study hour to noon, and the
  // evening task only from the end of dinner to the last study hour.
  input.tasks.push(task("sunday-morning", 180, "00:00", "12:00"), task("sunday-evening", 120, "19:00", "23:59"));
  return input;
}

test("the ordinary week places both Sunday tasks at the edges of the study hours", () => {
  const plan = asLocalTimes(buildPlan(weekWithSundayWork(ORDINARY)), ORDINARY);
  const sunday = plan.blocks.filter((block) => block.taskId.startsWith("sunday-"));
  assert.deepEqual(
    sunday.map((block) => [block.taskId, block.startAt, block.endAt]),
    [["sunday-morning", "Sun 09:00", "Sun 12:00"], ["sunday-evening", "Sun 19:00", "Sun 21:00"]],
  );
});

for (const [name, monday] of [["fall back", "2026-10-26"], ["spring forward", "2027-03-08"]] as const) {
  test(`the week that clocks ${name} is planned at the same local times as an ordinary week`, () => {
    const week: PlannerWeek = { dates: weekDates(monday), timeZone: CHICAGO };
    const input = weekWithSundayWork(week);
    const ordinary = weekWithSundayWork(ORDINARY);
    const plan = asLocalTimes(buildPlan(input), week);
    const expected = asLocalTimes(buildPlan(ordinary), ORDINARY);
    assert.deepEqual(plan.blocks, expected.blocks);
    assert.deepEqual(plan.unscheduled, expected.unscheduled);
    assert.deepEqual(plan.metrics, expected.metrics);
    // The AI is offered the same local times too.
    assert.deepEqual(
      asLocalTimes(buildClaudePlanningContext(input), week),
      asLocalTimes(buildClaudePlanningContext(ordinary), ORDINARY),
    );
  });
}
