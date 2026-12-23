// A small week for tests of what happens in the middle of one: December 21 to
// 27, 2026, in Chicago, with only the events and tasks that a test names.

import { createDemoScenario } from "../../lib/loadlens/fixtures.ts";
import { studyHours, type PlannerWeek } from "../../lib/loadlens/planner-week.ts";
import type { FixedEvent, FlexibleTask, SchedulingInput } from "../../lib/loadlens/types.ts";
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
