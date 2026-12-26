// The demo week moved to another week and time zone, for tests of weeks other
// than the demo's own. Every event, task and draft keeps its weekday and its
// local time.

import { createDemoScenario } from "../../lib/loadlens/fixtures.ts";
import { studyHours, type PlannerWeek } from "../../lib/loadlens/planner-week.ts";
import { withRoutines } from "../../lib/loadlens/routines.ts";
import type { SchedulingInput } from "../../lib/loadlens/types.ts";
import {
  localDate,
  localMinuteOfDay,
  weekdayIndex,
  zonedIso,
} from "../../lib/loadlens/zoned-time.ts";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function clock(instant: string, timeZone: string) {
  const minute = localMinuteOfDay(instant, timeZone);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}

export function demoWeekMovedTo(week: PlannerWeek) {
  const demo = createDemoScenario();
  const from = demo.settings.timezone;
  const moved = (instant: string) =>
    zonedIso(week.dates[weekdayIndex(localDate(instant, from))], clock(instant, from), week.timeZone);

  const coreFixedEvents = demo.coreFixedEvents.map((event) => ({
    ...event,
    startAt: moved(event.startAt),
    endAt: moved(event.endAt),
  }));
  const tasks = demo.tasks.map((task) => ({
    ...task,
    earliestStartAt: moved(task.earliestStartAt),
    deadlineAt: moved(task.deadlineAt),
  }));
  const drafts = demo.drafts.map((draft) => ({
    ...draft,
    deadlineAt: draft.deadlineAt ? moved(draft.deadlineAt) : draft.deadlineAt,
  }));
  const settings = {
    ...demo.settings,
    timezone: week.timeZone,
    horizonStartAt: moved(demo.settings.horizonStartAt),
    horizonEndAt: moved(demo.settings.horizonEndAt),
  };
  const input: SchedulingInput = {
    fixedEvents: withRoutines(coreFixedEvents, {}, week),
    tasks,
    availability: studyHours(week),
    settings,
  };
  return { coreFixedEvents, tasks, drafts, settings, input };
}

/**
 * A copy of the value in which every date and time reads as the week's own
 * weekday and clock, such as "Sun 09:00", so two weeks can be compared.
 */
export function asLocalTimes<T>(value: T, week: PlannerWeek): T {
  const day = (date: string) => (week.dates.includes(date) ? DAYS[weekdayIndex(date)] : date);
  const text = JSON.stringify(value).replace(
    /(\d{4}-\d{2}-\d{2})(T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))?/g,
    (match, date: string, time?: string) =>
      time ? `${day(localDate(match, week.timeZone))} ${clock(match, week.timeZone)}` : day(date),
  );
  return JSON.parse(text) as T;
}
