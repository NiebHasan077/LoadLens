import { idLater } from "./calendar-file.ts";
import { isDemoWeek } from "./fixtures.ts";
import type { WeeklyPlannerSnapshot } from "./persistence.ts";
import { weekOf, type PlannerWeek } from "./planner-week.ts";
import { restOfWeek } from "./replan.ts";
import { isCommute, isRoutineEvent, withRoutines, type RoutineExceptions } from "./routines.ts";
import { roundUpToSlot } from "./scheduling-helpers.ts";
import { currentHorizon, hasEnded, startingWeek } from "./starting-week.ts";
import type { FixedEvent, PlanningSettings, SourceReference } from "./types.ts";
import { addDays, daysBetween, localDate, toZonedIso, weekdayIndex, zonedIso } from "./zoned-time.ts";

// The week that follows a saved one. Nothing says yet which events repeat, so
// classes and work shifts are taken to repeat every week, and all other
// events to happen once.

/** What came along into a new week and what stayed behind, each by title. */
export type Handover = {
  endedWeek: PlannerWeek;
  /** Classes and work shifts, on the same weekday at the same time. */
  repeated: string[];
  /** Tasks with work left and time before their deadline. */
  stillToDo: string[];
  /** Tasks that are still due, but whose planned time has all gone by. */
  done: string[];
  /** Tasks and drafts with work left and no time before their deadline. */
  tooLate: string[];
  /** Events that happened once. */
  oneOff: string[];
};

function titles(items: Array<{ title: string }>) {
  return [...new Set(items.map((item) => item.title))];
}

/** Whether a saved week has ended. The demo week's dates are fixed, so it never does. */
export function weekIsOver(settings: PlanningSettings, now: number) {
  return !isDemoWeek(settings) && hasEnded(settings, now);
}

/** The source of an event that is copied to a later week, where it stands for the calendar's next one. */
function sourceLater(source: SourceReference, days: number, move: (instant: string) => string): SourceReference {
  if (!source.externalId || !source.externalTime) return source;
  return {
    ...source,
    externalId: idLater(source.externalId, days),
    externalTime: source.externalTime.split("/").map(move).join("/"),
  };
}

/** The event on the same weekday of the week with these dates, at the same local time. */
function onSameWeekday(event: FixedEvent, { dates, timeZone }: PlannerWeek): FixedEvent {
  const date = localDate(event.startAt, timeZone);
  const days = daysBetween(date, dates[weekdayIndex(date)]);
  const move = (instant: string) => {
    const local = toZonedIso(instant, timeZone);
    return zonedIso(addDays(local.slice(0, 10), days), local.slice(11, 16), timeZone);
  };
  const source = sourceLater(event.source, days, move);
  const startAt = move(event.startAt);
  const endAt = move(event.endAt);
  if (Date.parse(endAt) > Date.parse(startAt)) return { ...event, source, startAt, endAt };
  // In a night when the clocks change, those times may leave nothing between them.
  const duration = Date.parse(event.endAt) - Date.parse(event.startAt);
  return { ...event, source, startAt, endAt: toZonedIso(Date.parse(startAt) + duration, timeZone) };
}

/**
 * The ended week's changed routines on the same weekdays of the new week, for
 * its events. A meal belongs to its day. A commute belongs to one trip, so its
 * change comes along only while the new week has that trip at the same time.
 */
function changedRoutines(
  saved: WeeklyPlannerSnapshot,
  coreFixedEvents: FixedEvent[],
  week: PlannerWeek,
): RoutineExceptions {
  const before = withRoutines(saved.coreFixedEvents, {}, weekOf(saved.settings));
  const after = withRoutines(coreFixedEvents, {}, week).filter(isRoutineEvent);
  return Object.fromEntries(
    Object.entries(saved.routineExceptions).flatMap(([oldId, changed]) => {
      const template = before.find(({ id }) => id === oldId);
      if (!template) return [];
      const { startAt } = onSameWeekday(template, week);
      const same = after.find((routine) => routine.title === template.title && (isCommute(template)
        ? Date.parse(routine.startAt) === Date.parse(startAt)
        : localDate(routine.startAt, week.timeZone) === localDate(startAt, week.timeZone)));
      if (!same) return [];
      return [[same.id, changed && { ...onSameWeekday(changed, week), id: same.id }]];
    }),
  );
}

/**
 * The week to plan at `now` for a student whose saved week is over: the
 * current one in the same time zone, with the classes, work shifts and
 * changed routines on their weekdays, and what is left of each task that
 * still has time before its deadline.
 */
export function newWeekAfter(
  saved: WeeklyPlannerSnapshot,
  now: number,
): { week: WeeklyPlannerSnapshot; handover: Handover } {
  const settings = { ...saved.settings, ...currentHorizon(now, saved.settings.timezone) };
  const endedWeek = weekOf(saved.settings);
  const week = weekOf(settings);
  const firstStart = Math.max(roundUpToSlot(now), Date.parse(settings.horizonStartAt));

  const isAhead = (event: FixedEvent) => Date.parse(event.endAt) > now;
  const repeats = ({ category }: FixedEvent) => category === "class" || category === "work";
  // A shift late on Sunday may still be ahead, but the next Sunday has one too.
  const comesAlong = (event: FixedEvent) => repeats(event)
    && (!isAhead(event) || localDate(event.startAt, settings.timezone) <= endedWeek.dates[6]);
  const staysBehind = (event: FixedEvent) => !repeats(event) && !isAhead(event);
  const coreFixedEvents = saved.coreFixedEvents
    .filter((event) => !staysBehind(event))
    .map((event) => comesAlong(event) ? onSameWeekday(event, week) : event);
  const routineExceptions = changedRoutines(saved, coreFixedEvents, week);

  const hasTime = (
    { deadlineAt, earliestStartAt }: { deadlineAt?: string; earliestStartAt?: string },
  ) => !deadlineAt
    || Date.parse(deadlineAt) > Math.max(firstStart, Date.parse(earliestStartAt ?? settings.horizonStartAt));
  const left = restOfWeek(
    { fixedEvents: [], tasks: saved.tasks, availability: [], settings: saved.settings },
    saved.plan,
    now,
  ).input.tasks;
  const isDone = ({ id }: { id: string }) => !left.some((task) => task.id === id);
  const tasks = left.filter(hasTime).map((task) => ({
    ...task,
    // The Coach changes only tasks that start in the week it shows.
    earliestStartAt: Date.parse(task.earliestStartAt) < Date.parse(settings.horizonStartAt)
      ? settings.horizonStartAt
      : task.earliestStartAt,
  }));
  const drafts = saved.drafts.filter(hasTime);

  return {
    week: startingWeek({ coreFixedEvents, drafts, routineExceptions, settings, tasks }, now),
    handover: {
      endedWeek,
      repeated: titles(saved.coreFixedEvents.filter(comesAlong)),
      stillToDo: titles(tasks),
      done: titles(saved.tasks.filter((task) => isDone(task) && hasTime(task))),
      tooLate: titles([...left, ...saved.drafts].filter((item) => !hasTime(item))),
      oneOff: titles(saved.coreFixedEvents.filter(staysBehind)),
    },
  };
}
