import assert from "node:assert/strict";
import test from "node:test";
import { MOST_DECISIONS } from "../lib/loadlens/calendar-decisions.ts";
import { MOST_DRAFTS, MOST_WEEK_ITEMS } from "../lib/loadlens/calendar-import.ts";
import { newWeekAfter } from "../lib/loadlens/new-week.ts";
import type { PlannedWeek, WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { LARGEST_PLANNER_FILE, plannerFile, readPlannerFile } from "../lib/loadlens/planner-file.ts";
import { LONGEST_TITLE } from "../lib/loadlens/planner-items.ts";
import { weekOf } from "../lib/loadlens/planner-week.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { stableHash } from "../lib/loadlens/scheduling-helpers.ts";
import { currentHorizon, planWeek, schedulingInputOf } from "../lib/loadlens/starting-week.ts";
import type { Plan, PlanningSettings, SourceReference } from "../lib/loadlens/types.ts";
import { LONGEST_WISHES } from "../lib/loadlens/wishes.ts";
import { addDays } from "../lib/loadlens/zoned-time.ts";
import { at, DECEMBER_WEEK, FRIDAY, MONDAY, task, week, withLastBlockLater } from "./helpers/december-week.ts";

// A save that is refused loses the student's work, so the most that a planner
// can hold must fit into one. `Required` makes a new field of a snapshot a type
// error here until it is part of that.

/** A text of the greatest length. A Chinese character takes three bytes, the most that a common one does. */
const longest = (start: string, length = LONGEST_TITLE) => start.padEnd(length, "学");

function fromCalendar(id: string, externalTime: string): SourceReference {
  const calendarId = stableHash("School");
  return { kind: "calendar", label: "Calendar", externalId: id.padEnd(100, "u"), externalTime, calendarId };
}

/**
 * A week full of tasks, whose AI plan the student has chosen. Of the lengths and
 * rhythms that a student can choose, these make the largest plans.
 */
function fullestWeek(monday: string, name: string): Required<PlannedWeek> {
  const now = Date.parse(at(monday, "07:00"));
  const settings: PlanningSettings = {
    ...week([]).settings,
    ...currentHorizon(now, DECEMBER_WEEK.timeZone),
    workRhythm: "early-bird",
  };
  const tasks = Array.from({ length: MOST_WEEK_ITEMS }, (_, index) => {
    const deadlineAt = at(addDays(monday, index % 2 ? 20 : 13), "21:00");
    return task(`imported-1798000000000-${name}-${index}`, 45, {
      title: longest(`${name} ${index} `),
      earliestStartAt: settings.horizonStartAt,
      deadlineAt,
      priority: "should",
      splitting: { allowed: true, minimumBlockMinutes: 15 },
      source: fromCalendar(`${name}-${index}-`, deadlineAt),
    });
  });
  const routineExceptions = Object.fromEntries(withRoutines([], {}, weekOf(settings))
    .map((meal) => [meal.id, { ...meal, title: longest(meal.id) }]));
  const planned = planWeek({ coreFixedEvents: [], routineExceptions, settings, tasks }, now);
  const wishes = longest("", LONGEST_WISHES);
  const plan: Plan = {
    ...withLastBlockLater(schedulingInputOf(planned), planned.plan),
    wishes: { inWords: wishes, read: Array.from({ length: 20 }, () => ({ kind: "other", words: longest("", 25) })) },
  };
  return {
    ...planned,
    acceptedPlan: { ...plan, status: "accepted" },
    // A week holds so many items in all, and a class takes less room than a task with its blocks.
    cancelled: [],
    localPlan: planned.plan,
    plan,
    planSource: "claude",
    wishes,
  };
}

test("the most that a student can plan fits into a save, and into a file that loads again", () => {
  const drafts = Array.from({ length: MOST_DRAFTS }, (_, index) => {
    const deadlineAt = at(FRIDAY, "23:59");
    return {
      id: `imported-1798000000000-draft-${index}`,
      title: longest(`draft ${index} `),
      deadlineAt,
      source: fromCalendar(`draft-${index}-`, deadlineAt),
      confirmationState: "estimate-needed" as const,
    };
  });
  const before = { ...fullestWeek(addDays(MONDAY, -7), "before"), drafts };
  const state: Required<WeeklyPlannerSnapshot> = {
    ...fullestWeek(MONDAY, "this"),
    calendarDecisions: Array.from({ length: MOST_DECISIONS }, (_, index) =>
      `${at(MONDAY, "10:00")}/${at(MONDAY, "11:00")} kept ${`lesson-${index}-`.padEnd(100, "u")}`),
    drafts,
    // The week before was as full, and the card that says what came along is still open.
    handover: newWeekAfter(before, Date.parse(at(MONDAY, "07:30"))).handover,
    nextWeek: fullestWeek(addDays(MONDAY, 7), "next"),
  };
  const { text } = plannerFile("weekly", state, Date.parse(at(MONDAY, "08:00")));
  assert.deepEqual(readPlannerFile("weekly", text), { state: JSON.parse(JSON.stringify(state)) });
  // What a file of this size holds fits into a save (planner-file.test.ts).
  const bytes = new TextEncoder().encode(text).length;
  assert.ok(bytes <= LARGEST_PLANNER_FILE, `the file has ${bytes} bytes`);
});
