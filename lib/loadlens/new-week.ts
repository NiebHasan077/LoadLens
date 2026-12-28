import { decidedForCopies } from "./calendar-decisions.ts";
import { idLater } from "./calendar-file.ts";
import { isDemoWeek } from "./fixtures.ts";
import type { Handover, PlannedWeek, WeeklyPlannerSnapshot } from "./persistence.ts";
import { LONGEST_TASK_MINUTES } from "./planner-items.ts";
import { weekOf, type PlannerWeek } from "./planner-week.ts";
import { restOfWeek, withEstimate, withoutMinutes } from "./replan.ts";
import { isCommute, isRoutineEvent, withRoutines, type RoutineExceptions } from "./routines.ts";
import { measurePlan } from "./scheduler.ts";
import { minutesOf, roundUpToSlot } from "./scheduling-helpers.ts";
import { isSample, takingPlace } from "./source.ts";
import {
  currentHorizon,
  hasEnded,
  planWeek,
  schedulingInputOf,
  startingWeek,
  startOfNextWeek,
  type WeekContents,
} from "./starting-week.ts";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
  PlanningSettings,
  SourceReference,
} from "./types.ts";
import { eventsWithCancelled, type WeekEvents } from "./week-events.ts";
import { addDays, daysBetween, localDate, toZonedIso, weekdayIndex, zonedIso } from "./zoned-time.ts";

// The week that follows a saved one, or the one that a student plans before it
// starts. Nothing says yet which events repeat, so classes and work shifts are
// taken to repeat every week, and all other events to happen once.

/** The most tasks whose work counts as done that a new week asks about, the latest first, so that a saved week has room for them. */
const MOST_DONE_WORK = 100;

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
    ...takingPlace(source),
    externalId: idLater(source.externalId, days),
    externalTime: source.externalTime.split("/").map(move).join("/"),
  };
}

/** Whether an event is one that LoadLens takes along into the next week: a class or a work shift. */
export function repeatsWeekly({ category }: Pick<FixedEvent, "category">) {
  return category === "class" || category === "work";
}

/**
 * Whether the student can cancel an event for one week. The next one has it again then. Sample
 * data stays, and so does a meal, whose type they can change.
 */
export function canBeCancelled(event: Pick<FixedEvent, "category" | "id" | "source">) {
  return repeatsWeekly(event) && !isSample(event.source) && !isRoutineEvent(event);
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
  const before = withRoutines(eventsWithCancelled(saved), {}, weekOf(saved.settings));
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
 * What is left to do of a saved week, for the week with these settings that a student
 * opens at `now`. While they have not closed the card that asks for the work of the
 * weeks before that counts as done, the new week asks for it too.
 */
function workLeft(saved: WeeklyPlannerSnapshot, settings: PlanningSettings, now: number) {
  const firstStart = Math.max(roundUpToSlot(now), Date.parse(settings.horizonStartAt));
  const hasTime = (
    { deadlineAt, earliestStartAt }: { deadlineAt?: string; earliestStartAt?: string },
  ) => !deadlineAt
    || Date.parse(deadlineAt) > Math.max(firstStart, Date.parse(earliestStartAt ?? settings.horizonStartAt));
  /** The Coach changes only tasks that start in the week it shows. */
  const fromNewWeek = (task: FlexibleTask): FlexibleTask => ({
    ...task,
    earliestStartAt: Date.parse(task.earliestStartAt) < Date.parse(settings.horizonStartAt)
      ? settings.horizonStartAt
      : task.earliestStartAt,
  });
  const { input: { tasks: left }, started } = restOfWeek(schedulingInputOf(saved), saved.plan, now);
  const isDone = ({ id }: { id: string }) => !left.some((task) => task.id === id);
  // The student may expect a task to take less by now than what was planned of it.
  const doneMinutes = ({ estimatedMinutes, id }: FlexibleTask) =>
    Math.min(estimatedMinutes, minutesOf(started.filter(({ taskId }) => taskId === id)));
  const doneWork = saved.tasks
    .filter((task) => doneMinutes(task) > 0)
    .map((task) => withEstimate(task, doneMinutes(task)));
  return {
    tasks: left.filter(hasTime).map(fromNewWeek),
    drafts: saved.drafts.filter(hasTime),
    done: saved.tasks.filter((task) => isDone(task) && hasTime(task)),
    doneWork: withMoreWork(doneWork, saved.handover?.doneWork ?? [])
      .filter(hasTime)
      .map(fromNewWeek)
      .slice(0, MOST_DONE_WORK),
    tooLate: [...left, ...saved.drafts].filter((item) => !hasTime(item)),
  };
}

/** The tasks with this work added. A task that both lists hold gets the minutes of both. */
function withMoreWork(tasks: FlexibleTask[], more: FlexibleTask[]): FlexibleTask[] {
  const minutes = new Map(more.map(({ estimatedMinutes, id }) => [id, estimatedMinutes]));
  return [
    ...tasks.map((task) => {
      const added = minutes.get(task.id);
      return added ? withEstimate(task, Math.min(LONGEST_TASK_MINUTES, task.estimatedMinutes + added)) : task;
    }),
    ...more.filter(({ id }) => !tasks.some((task) => task.id === id)),
  ];
}

/**
 * The tasks of a new week, and what its card says, once the student has said that
 * they did only this many minutes of `work`, which counts as done. The rest is to do.
 */
export function withWorkBack(
  { handover, tasks }: { handover: Handover; tasks: FlexibleTask[] },
  work: FlexibleTask,
  doneMinutes: number,
): { handover: Handover; tasks: FlexibleTask[] } {
  const back = work.estimatedMinutes - doneMinutes;
  return {
    tasks: withMoreWork(tasks, [withEstimate(work, back)]),
    handover: {
      ...handover,
      stillToDo: [...new Set([...handover.stillToDo, work.title])],
      done: handover.done.filter((title) => title !== work.title),
      doneWork: handover.doneWork?.flatMap((task) => task.id === work.id ? withoutMinutes(task, back) : [task]),
    },
  };
}

/** A planned week, planned again at `now` with this change. What the student accepted and wished for stays with it. */
function plannedAgain(planned: PlannedWeek, change: Partial<WeekContents>, now: number): PlannedWeek {
  return {
    ...planWeek({ ...planned, ...change }, now, planned.plan),
    acceptedPlan: planned.acceptedPlan,
    ...(planned.wishes && { wishes: planned.wishes }),
  };
}

/** The week that the student has planned ahead. It is planned again only when there is more work for it. */
function plannedWeek(
  planned: PlannedWeek,
  { drafts, tasks }: Pick<WeeklyPlannerSnapshot, "drafts" | "tasks">,
  now: number,
): WeeklyPlannerSnapshot {
  const week = tasks.length > 0
    ? plannedAgain(planned, { tasks: withMoreWork(planned.tasks, tasks) }, now)
    : planned;
  return { ...week, drafts };
}

/**
 * Those of `events` that are this one: its copy, or else what a calendar holds under
 * the same id, or else what has its title and times, as when it was typed in twice.
 */
function sameEvents(event: FixedEvent, events: FixedEvent[]) {
  const { externalId } = event.source;
  const ways: Array<(other: FixedEvent) => boolean> = [
    ({ id }) => id === event.id,
    ({ source }) => externalId !== undefined && source.externalId === externalId,
    ({ endAt, startAt, title }) => title === event.title
      && Date.parse(startAt) === Date.parse(event.startAt)
      && Date.parse(endAt) === Date.parse(event.endAt),
  ];
  return ways.map((isSame) => events.filter(isSame)).find((found) => found.length > 0) ?? [];
}

/** The classes and work shifts that a change of the current week has brought into the next one or taken out of it, by title. */
export type ChangedRepeats = { added: string[]; removed: string[] };

/**
 * A next week that the student has planned already, once a change has turned the
 * current one from `before` into `after`. The classes and work shifts that come
 * into the current week come into it too, and those that the student deletes leave
 * both, unless another of the current week stands for them, or they are no class or
 * shift any more. Null when it stays as it is. One that only moves, or is cancelled
 * in the current week, is as it was next week.
 */
export function withSameRepeats(
  nextWeek: PlannedWeek,
  { after, before }: Record<"after" | "before", WeekEvents>,
  now: number,
): ChangedRepeats & { week: PlannedWeek } | null {
  const week = weekOf(nextWeek.settings);
  const nextWeekday = (event: FixedEvent) => onSameWeekday(event, week);
  // A date that a calendar has moved out of the current week is one alone.
  const repeatedIn = (events: WeekEvents) => eventsWithCancelled(events)
    .filter((event) => repeatsWeekly(event) && localDate(event.startAt, week.timeZone) < week.dates[0]);
  const isIn = (events: FixedEvent[], { id }: FixedEvent) => events.some((event) => event.id === id);
  const [repeatedAfter, repeatedBefore] = [after, before].map(repeatedIn);
  const known = eventsWithCancelled(nextWeek);
  const knownAs = (event: FixedEvent) => sameEvents(nextWeekday(event), known);
  const added = repeatedAfter
    .filter((event) => !isIn(repeatedBefore, event) && knownAs(event).length === 0)
    .map(nextWeekday);
  const deleted = new Set(
    repeatedBefore.filter((event) => !isIn(eventsWithCancelled(after), event)).flatMap(knownAs),
  );
  const stillStoodFor = new Set(repeatedAfter.flatMap(knownAs));
  const removed = known.filter((event) => repeatsWeekly(event) && deleted.has(event) && !stillStoodFor.has(event));
  if (added.length + removed.length === 0) return null;
  const stays = (event: FixedEvent) => !removed.includes(event);
  return {
    added: titles(added),
    removed: titles(removed),
    week: plannedAgain(nextWeek, {
      cancelled: nextWeek.cancelled?.filter(stays),
      coreFixedEvents: [...nextWeek.coreFixedEvents.filter(stays), ...added],
    }, now),
  };
}

/**
 * The week to plan at `now` for a student whose saved week is over. It is the
 * one that they have planned ahead, or else the current one in the same time
 * zone, with the classes, work shifts and changed routines on their weekdays.
 * What is left of each task comes along while it has time before its deadline.
 */
export function newWeekAfter(
  saved: WeeklyPlannerSnapshot,
  now: number,
): { week: WeeklyPlannerSnapshot; handover: Handover } {
  const { nextWeek } = saved;
  const settings = nextWeek?.settings
    ?? { ...saved.settings, ...currentHorizon(now, saved.settings.timezone) };
  const [endedWeek, week] = [saved.settings, settings].map(weekOf);

  const isAhead = (event: FixedEvent) => Date.parse(event.endAt) > now;
  // A shift late on Sunday may still be ahead, but the next Sunday has one too.
  const comesAlong = (event: FixedEvent) => repeatsWeekly(event)
    && (!isAhead(event) || localDate(event.startAt, settings.timezone) <= endedWeek.dates[6]);
  const later = (event: FixedEvent) => onSameWeekday(event, week);
  // What was cancelled was so for that week alone.
  const events = eventsWithCancelled(saved);
  // What the student has decided about their calendar is about no week in particular.
  const decided = saved.calendarDecisions && {
    calendarDecisions: decidedForCopies(
      saved.calendarDecisions,
      events.filter(comesAlong).map((event) => ({ copy: later(event), event })),
    ),
  };
  if (nextWeek && hasEnded(nextWeek.settings, now)) {
    // The student was away for that week too, so it is the one to go on from.
    const left = restOfWeek(schedulingInputOf(saved), saved.plan, now).input.tasks;
    const { handover, week: found } = newWeekAfter(
      { ...nextWeek, ...decided, drafts: saved.drafts, tasks: withMoreWork(nextWeek.tasks, left) },
      now,
    );
    const { doneWork } = workLeft(saved, found.settings, now);
    return {
      handover: { ...handover, doneWork: withMoreWork(handover.doneWork ?? [], doneWork).slice(0, MOST_DONE_WORK) },
      week: found,
    };
  }
  const staysBehind = (event: FixedEvent) => !repeatsWeekly(event) && !isAhead(event);
  const { done, doneWork, drafts, tasks, tooLate } = workLeft(saved, settings, now);

  function followingWeek() {
    const coreFixedEvents = events
      .filter((event) => !staysBehind(event))
      .map((event) => comesAlong(event) ? later(event) : event);
    const routineExceptions = changedRoutines(saved, coreFixedEvents, week);
    return startingWeek({ coreFixedEvents, drafts, routineExceptions, settings, tasks }, now);
  }

  const goesOn = ({ id }: FlexibleTask) => nextWeek?.tasks.some((task) => task.id === id) ?? false;
  return {
    week: { ...(nextWeek ? plannedWeek(nextWeek, { drafts, tasks }, now) : followingWeek()), ...decided },
    handover: {
      endedWeek,
      isPlanned: nextWeek !== undefined,
      repeated: nextWeek ? [] : titles(events.filter(comesAlong)),
      stillToDo: titles(tasks),
      done: titles(done.filter((task) => !goesOn(task))),
      doneWork,
      tooLate: titles(tooLate),
      oneOff: titles(events.filter(staysBehind)),
    },
  };
}

/** The current week as it is saved, and what becomes of it once the student plans the next one. */
export type WeekAhead = {
  saved: WeeklyPlannerSnapshot;
  current: WeeklyPlannerSnapshot;
  next: WeeklyPlannerSnapshot;
};

/**
 * The week after the current one, for a student who looks ahead: as it will
 * open if the current plan is followed to its end. Work that the current week
 * has no time for is part of it, so `current` is that week without this work.
 */
export function weekAhead(saved: WeeklyPlannerSnapshot): WeekAhead {
  const start = startOfNextWeek(saved.settings);
  const { week: next } = newWeekAfter(saved, start);
  const moved = new Map(workLeft(saved, next.settings, start).tasks
    .map(({ estimatedMinutes, id }) => [id, estimatedMinutes]));
  if (moved.size === 0) return { saved, current: saved, next };
  const tasks = saved.tasks.flatMap((task) => withoutMinutes(task, moved.get(task.id) ?? 0));
  const input = schedulingInputOf({ ...saved, tasks });
  const withoutMoved = (plan: Plan): Plan => {
    const left = { ...plan, unscheduled: plan.unscheduled.filter(({ taskId }) => !moved.has(taskId)) };
    return { ...left, ...measurePlan(input, left) };
  };
  const { localPlan, plan } = saved;
  return {
    saved,
    current: {
      ...saved,
      tasks,
      plan: withoutMoved(plan),
      ...(localPlan && { localPlan: withoutMoved(localPlan) }),
    },
    next,
  };
}

/**
 * What to save while next week is on screen as `shown`, with what belongs to no
 * week. Looking at it changes nothing. With the first change it is the student's
 * own, and the work that it takes over leaves the current week.
 */
export function savedWithNext(
  { current, next, saved }: WeekAhead,
  shown: PlannedWeek,
  { calendarDecisions, drafts }: Pick<WeeklyPlannerSnapshot, "calendarDecisions" | "drafts">,
): WeeklyPlannerSnapshot {
  const before = new Map<string, unknown>(Object.entries(next));
  const isUnchanged = Object.entries(shown).every(([part, value]) => before.get(part) === value);
  return isUnchanged
    ? { ...saved, drafts, calendarDecisions }
    : { ...current, drafts, nextWeek: shown, calendarDecisions };
}
