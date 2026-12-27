// A small week for tests of what happens in the middle of one: December 21 to
// 27, 2026, in Chicago, with only the events and tasks that a test names.

import { createDemoScenario } from "../../lib/loadlens/fixtures.ts";
import type { PlannedWeek, WeeklyPlannerSnapshot } from "../../lib/loadlens/persistence.ts";
import { studyHours, weekOf, type PlannerWeek } from "../../lib/loadlens/planner-week.ts";
import { withRoutines } from "../../lib/loadlens/routines.ts";
import { buildPlan, measurePlan } from "../../lib/loadlens/scheduler.ts";
import type { FixedEvent, FlexibleTask, Plan, SchedulingInput } from "../../lib/loadlens/types.ts";
import { weekDates, zonedIso } from "../../lib/loadlens/zoned-time.ts";

export const DECEMBER_WEEK: PlannerWeek = {
  dates: weekDates("2026-12-21"),
  timeZone: "America/Chicago",
};
export const [MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY] = DECEMBER_WEEK.dates;

const source = { kind: "manual", label: "Student entered" } as const;

export function at(date: string, time: string) {
  return zonedIso(date, time, DECEMBER_WEEK.timeZone);
}

export function task(id: string, estimatedMinutes: number, changes: Partial<FlexibleTask> = {}): FlexibleTask {
  return {
    id,
    title: id,
    earliestStartAt: at(MONDAY, "08:00"),
    deadlineAt: at(SUNDAY, "21:00"),
    estimatedMinutes,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 60 },
    source,
    estimateConfirmed: true,
    ...changes,
  };
}

export function event(id: string, startAt: string, endAt: string): FixedEvent {
  return { id, title: id, startAt, endAt, category: "personal", source };
}

export function week(tasks: FlexibleTask[], fixedEvents: FixedEvent[] = []): SchedulingInput {
  return {
    fixedEvents,
    tasks,
    availability: studyHours(DECEMBER_WEEK),
    settings: {
      ...createDemoScenario().settings,
      timezone: DECEMBER_WEEK.timeZone,
      horizonStartAt: at(MONDAY, "08:00"),
      horizonEndAt: at(SUNDAY, "21:00"),
    },
  };
}

/** The plan with its last block an hour later, as valid as before and not what the scheduler would make now. */
export function withLastBlockLater(input: SchedulingInput, plan: Plan): Plan {
  const later = (time: string) => new Date(Date.parse(time) + 3_600_000).toISOString();
  const last = plan.blocks[plan.blocks.length - 1];
  const blocks = plan.blocks.map((block) =>
    block === last ? { ...block, startAt: later(block.startAt), endAt: later(block.endAt) } : block);
  return { ...plan, blocks, ...measurePlan(input, { blocks, unscheduled: plan.unscheduled }) };
}

/** A week as the planner saves it when it is planned before it begins. */
export function saved(
  { tasks, fixedEvents, settings }: Pick<SchedulingInput, "tasks" | "fixedEvents" | "settings">,
  changes: Partial<WeeklyPlannerSnapshot> = {},
): WeeklyPlannerSnapshot {
  const plannerWeek = weekOf(settings);
  return {
    settings,
    coreFixedEvents: fixedEvents,
    routineExceptions: {},
    tasks,
    drafts: [],
    plan: buildPlan({
      fixedEvents: withRoutines(fixedEvents, changes.routineExceptions ?? {}, plannerWeek),
      tasks,
      availability: studyHours(plannerWeek, settings.workRhythm),
      settings,
    }),
    acceptedPlan: null,
    planSource: "deterministic",
    ...changes,
  };
}

/** The parts of a saved week that belong to one week, as the planner has them on screen. */
export function onScreen({
  acceptedPlan,
  cancelled,
  coreFixedEvents,
  localPlan,
  plan,
  planSource,
  routineExceptions,
  settings,
  tasks,
  wishes,
}: WeeklyPlannerSnapshot): PlannedWeek {
  return {
    settings,
    coreFixedEvents,
    cancelled,
    routineExceptions,
    tasks,
    plan,
    acceptedPlan,
    planSource,
    localPlan,
    wishes,
  };
}
