import {
  analyzeCoursePlan,
  WEEKDAY_NAMES,
  type CoursePlanAnalysis,
  type CourseSection,
  type WeeklyCommitment,
} from "./course-planner.ts";
import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  Plan,
  PlanningSettings,
  ScheduledTaskBlock,
  SchedulingInput,
} from "./types.ts";
import {
  clockTimes,
  DAY_NAMES,
  formatCalendarMinute,
  formatDay,
  formatDayAndTime,
  formatDuration,
  namedDays,
} from "./calendar-display.ts";
import type { CoachItemKind, CoachPlanner } from "./coach-contracts.ts";
import { groupBy } from "./group-by.ts";
import { deadlinesLeftOut, waitingMinutes, workThatCanWait, type WaitingDeadline } from "./later-work.ts";
import { canBeCancelled } from "./new-week.ts";
import { weekOf } from "./planner-week.ts";
import { planAsOf, restOfWeek } from "./replan.ts";
import { isCommute, isRoutineEvent } from "./routines.ts";
import { buildSlots, calculateLoadBalance, datesWithFreeTime, problemsOf, stretchesOf } from "./scheduler.ts";
import { minutesOf, stableHash } from "./scheduling-helpers.ts";
import { currentTimeField } from "./starting-week.ts";
import { verdictOf } from "./verdict.ts";
import type { CancelledEvent } from "./week-events.ts";
import { localDate, toZonedIso, weekdayIndex, zonedIso } from "./zoned-time.ts";

export type WeeklyCoachState = {
  fixedEvents: FixedEvent[];
  tasks: FlexibleTask[];
  availability: AvailabilityWindow[];
  settings: PlanningSettings;
  plan: Plan;
  /** The deadlines without an estimate. A page that is older than this field sends none. */
  waitingDeadlines?: WaitingDeadline[];
  /** The classes and work shifts that do not take place this time. A page that is older sends none, and cannot cancel one. */
  cancelled?: CancelledEvent[];
};

export type CourseCoachState = {
  selectedCourses: CourseSection[];
  commitments: WeeklyCommitment[];
};

export type CoachFact = {
  id: string;
  label: string;
  value: string | number | string[] | number[];
};

type CoachItemBase = {
  id: string;
  title: string;
  kind: CoachItemKind;
  editable: boolean;
};

/** What a week holds: an event, a task or a block of planned work. */
type WeekItem =
  | (CoachItemBase & {
      kind: "fixed-event";
      startAt: string;
      endAt: string;
      category: FixedEvent["category"];
      location: FixedEvent["location"] | null;
      sourceKind: FixedEvent["source"]["kind"];
      /** Whether the student can cancel it for this week alone. Only the Coach Context has it. */
      canCancel?: true;
    })
  | (CoachItemBase & {
      kind: "flexible-task";
      earliestStartAt: string;
      deadlineAt: string;
      estimatedMinutes: number;
      priority: FlexibleTask["priority"];
      splitting: FlexibleTask["splitting"];
      preferredLocation: FlexibleTask["preferredLocation"] | null;
      sourceKind: FlexibleTask["source"]["kind"];
      /** Its Unscheduled Work, when it has any. Only the Coach Context has it. */
      unscheduled?: { minutes: number; canWait: boolean };
    })
  | (CoachItemBase & {
      kind: "scheduled-block";
      taskId: string;
      startAt: string;
      endAt: string;
      priority: FlexibleTask["priority"] | null;
    });

export type WeeklyCoachItem =
  | WeekItem
  | (CoachItemBase & { kind: "waiting-deadline"; deadlineAt: string })
  | (CoachItemBase & { kind: "cancelled-event"; startAt: string; endAt: string });

export type CourseCoachItem =
  | (CoachItemBase & {
      kind: "course-section";
      code: string;
      section: string;
      credits: number;
      meetings: CourseSection["meetings"];
    })
  | (CoachItemBase & {
      kind: "weekly-commitment";
      meetings: WeeklyCommitment["meetings"];
      effort: WeeklyCommitment["effort"];
      source: WeeklyCommitment["source"] | null;
    });

export type WeeklyCoachContext = {
  planner: "weekly";
  stateFingerprint: string;
  timezone: string;
  /** What time it is in the student's week. The demo week, whose dates are fixed, has none. */
  currentTime?: string;
  horizonStartAt: string;
  horizonEndAt: string;
  days: Array<{ name: string; date: string }>;
  items: WeeklyCoachItem[];
  facts: CoachFact[];
};

export type CourseCoachContext = {
  planner: "courses";
  stateFingerprint: string;
  items: CourseCoachItem[];
  facts: CoachFact[];
};

export type CoachContext = WeeklyCoachContext | CourseCoachContext;

function sortById<T extends { id: string }>(items: readonly T[]) {
  return [...items].sort((left, right) => left.id.localeCompare(right.id));
}

function sortedMeetings<T extends { day: number; startMinute: number; endMinute: number }>(meetings: readonly T[]) {
  return [...meetings].sort(
    (left, right) =>
      left.day - right.day ||
      left.startMinute - right.startMinute ||
      left.endMinute - right.endMinute,
  );
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, candidate]) => candidate !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, candidate]) => [key, canonicalize(candidate)]),
  );
}

export function coachStateFingerprint(value: unknown) {
  return stableHash(JSON.stringify(canonicalize(value)));
}

export function assertCoachStateFingerprint(expected: string, current: string) {
  if (!expected || expected !== current) {
    throw new Error("This proposal is stale because the planner changed");
  }
}

/** What a day of the week holds: its events and its work in minutes, and one line for each of them, in order. */
type DayLoad = { date: string; name: string; events: number; work: number; lines: string[] };

/** What each day of the week holds after `from`. Meals take up every day, so they do not count. */
function dayLoads({ fixedEvents, plan, settings, tasks }: WeeklyCoachState, from: number): DayLoad[] {
  const { dates, timeZone } = weekOf(settings);
  const titles = titlesById(tasks);
  const entries = [
    ...fixedEvents.filter((event) => !isRoutineEvent(event) || isCommute(event))
      .map(({ endAt, startAt, title }) => ({ endAt, isWork: false, startAt, title })),
    ...plan.blocks.map(({ endAt, startAt, taskId }) =>
      ({ endAt, isWork: true, startAt, title: titles.get(taskId) ?? UNKNOWN_WORK })),
  ].filter(({ endAt }) => Date.parse(endAt) > from)
    .sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));
  const byDate = groupBy(entries, ({ startAt }) => localDate(startAt, timeZone));
  const minutesAhead = (some: typeof entries) => some.reduce((minutes, { endAt, startAt }) =>
    minutes + (Date.parse(endAt) - Math.max(Date.parse(startAt), from)) / 60_000, 0);
  return dates.map((date, day) => {
    const ofDay = byDate.get(date) ?? [];
    return {
      date,
      name: DAY_NAMES[day],
      events: minutesAhead(ofDay.filter(({ isWork }) => !isWork)),
      work: minutesAhead(ofDay.filter(({ isWork }) => isWork)),
      lines: ofDay.map((entry) => `${clockTimes(entry, timeZone)}: ${entry.title}`),
    };
  });
}

/**
 * The days that hold the most, and how long that is. A tie names them all, and
 * a week that holds nothing has no busiest day.
 */
function busiestDays(loads: DayLoad[]) {
  const most = Math.max(...loads.map(({ events, work }) => events + work));
  return {
    days: loads.filter(({ events, work }) => most > 0 && events + work === most).map(({ name }) => name),
    minutes: most,
  };
}

/**
 * The most work that one day holds, once for each day that holds it, as the metrics of a plan
 * measure it for the days of `rest`. It need not be the busiest day, which counts events too.
 */
function mostWork({ blocks }: Plan, rest: SchedulingInput) {
  const { dailyMinutes, peakDailyFlexibleMinutes: most } =
    calculateLoadBalance(blocks, rest.settings.timezone, datesWithFreeTime(rest));
  return [...dailyMinutes].flatMap(([date, minutes]) =>
    most > 0 && minutes === most ? [`${formatDuration(most)} on ${DAY_NAMES[weekdayIndex(date)]}`] : []);
}

/** What a day holds and how much of it is still free for work, in words. */
function dayInWords({ events, work }: DayLoad, freeMinutes: number) {
  const parts = [
    ...(events > 0 ? [`${formatDuration(events)} of events and commutes`] : []),
    ...(work > 0 ? [`${formatDuration(work)} of work`] : []),
  ];
  const planned = parts.length === 2
    ? `${formatDuration(events + work)} planned: ${parts.join(", ")}`
    : parts[0] ?? "Nothing planned";
  const left = freeMinutes > 0 ? `${formatDuration(freeMinutes)} still free` : "No time left";
  return `${planned}. ${left} for work.`;
}

/** The times on each date that are still free for work, next to the week's events and these blocks of planned work. */
function freeTimes(rest: SchedulingInput, blocks: readonly ScheduledTaskBlock[]) {
  const { slots } = buildSlots({ ...rest, fixedEvents: [...rest.fixedEvents, ...blocks] });
  const stretches = stretchesOf(slots.filter(({ occupied }) => !occupied)).map((stretch) => ({
    date: stretch[0].dayKey,
    startAt: stretch[0].startAt,
    endAt: toZonedIso(stretch[stretch.length - 1].end, rest.settings.timezone),
  }));
  return groupBy(stretches, ({ date }) => date);
}

/** A date of the week, such as "Thu, Dec 24". */
function dateInWords(date: string, timeZone: string, now: number) {
  return formatDay(zonedIso(date, "12:00", timeZone), timeZone, now);
}

/**
 * What each day of `rest` holds, as a sum and as a list, and when it is still free for
 * work. `rest` is what is still ahead of the week, or all of it. The student may ask about
 * a Friday of another week than the one on screen, so each fact has the date of its day.
 */
function weekdayFacts(
  loads: DayLoad[],
  rest: SchedulingInput,
  blocks: readonly ScheduledTaskBlock[],
  isUnderWay: boolean,
  now: number,
): CoachFact[] {
  const { horizonStartAt, timezone } = rest.settings;
  const today = localDate(horizonStartAt, timezone);
  const freeByDate = freeTimes(rest, blocks);
  return loads.filter(({ date }) => date >= today).flatMap((load) => {
    const id = `weekly.${load.name.toLowerCase()}`;
    const date = dateInWords(load.date, timezone, now);
    const day = isUnderWay && load.date === today ? `${date}, from now on` : date;
    const free = freeByDate.get(load.date) ?? [];
    return [
      { id, label: day, value: dayInWords(load, minutesOf(free)) },
      { id: `${id}-list`, label: `What is on ${day}`, value: load.lines },
      { id: `${id}-free`, label: `Free for work on ${day}`, value: free.map((time) => clockTimes(time, timezone)) },
    ];
  });
}

/** A deadline of a task, or one that waits for an estimate. */
type Due = WaitingDeadline & { isWaiting: boolean };

/** What is due after `from`, the first one first: the work that is left, and what waits for an estimate. */
function dueAfter(from: number, tasks: readonly FlexibleTask[], waiting: readonly WaitingDeadline[]): Due[] {
  return [
    ...tasks.map(({ deadlineAt, id, title }) => ({ id, title, deadlineAt, isWaiting: false })),
    ...waiting.map((deadline) => ({ ...deadline, isWaiting: true })),
  ].filter(({ deadlineAt }) => Date.parse(deadlineAt) > from)
    .sort((left, right) => Date.parse(left.deadlineAt) - Date.parse(right.deadlineAt));
}

/** What is due next, which can be several things at once, what is due until the end of the week, and what after it. */
function deadlineFacts(due: readonly Due[], settings: PlanningSettings, now: number): CoachFact[] {
  const { dates, timeZone } = weekOf(settings);
  const sunday = dates[6];
  const lastDay = dateInWords(sunday, timeZone, now);
  const isInWeek = ({ deadlineAt }: Due) => localDate(deadlineAt, timeZone) <= sunday;
  // An estimate for what is due after the week can wait.
  const lines = (some: readonly Due[]) => some.map((one) =>
    `${formatDayAndTime(one.deadlineAt, timeZone, now)}: ${one.title}${one.isWaiting && isInWeek(one) ? ", waits for your estimate" : ""}`);
  const next = due.filter(({ deadlineAt }) => Date.parse(deadlineAt) === Date.parse(due[0].deadlineAt));
  return [
    { id: "weekly.next-deadline", label: "Next deadline", value: lines(next) },
    { id: "weekly.deadlines", label: `Deadlines until ${lastDay}`, value: lines(due.filter(isInWeek)) },
    { id: "weekly.later-deadlines", label: `Deadlines after ${lastDay}`, value: lines(due.filter((one) => !isInWeek(one))) },
  ];
}

export function weeklyFixedEventEditable(event: FixedEvent) {
  return event.source.kind === "manual";
}

/** The name of a block whose task is not in the week. */
const UNKNOWN_WORK = "Scheduled work";

function titlesById(tasks: readonly FlexibleTask[]) {
  return new Map(tasks.map(({ id, title }) => [id, title]));
}

/** The week's events, tasks and planned blocks as the Coach names them. */
export function weeklyCoachItems(state: WeeklyCoachState): WeekItem[] {
  const taskById = new Map(state.tasks.map((task) => [task.id, task]));
  return [
    ...sortById(state.fixedEvents).map((event): WeekItem => ({
      id: event.id,
      title: event.title,
      kind: "fixed-event",
      editable: weeklyFixedEventEditable(event),
      startAt: event.startAt,
      endAt: event.endAt,
      category: event.category,
      location: event.location ?? null,
      sourceKind: event.source.kind,
    })),
    ...sortById(state.tasks).map((task): WeekItem => ({
      id: task.id,
      title: task.title,
      kind: "flexible-task",
      // How long it takes and how it is planned are the student's to say, wherever its deadline comes from.
      editable: true,
      earliestStartAt: task.earliestStartAt,
      deadlineAt: task.deadlineAt,
      estimatedMinutes: task.estimatedMinutes,
      priority: task.priority,
      splitting: structuredClone(task.splitting),
      preferredLocation: task.preferredLocation ?? null,
      sourceKind: task.source.kind,
    })),
    ...sortById(state.plan.blocks).map((block): WeekItem => ({
      id: block.id,
      title: taskById.get(block.taskId)?.title ?? UNKNOWN_WORK,
      kind: "scheduled-block",
      editable: false,
      taskId: block.taskId,
      startAt: block.startAt,
      endAt: block.endAt,
      priority: taskById.get(block.taskId)?.priority ?? null,
    })),
  ];
}

/**
 * What the student can name to the Coach at `now`: what the week holds, what is cancelled in it, and
 * the deadlines without an estimate. As in the Coach Context, one that is over in a week under way is
 * no deadline any more.
 */
export function namedItems(state: WeeklyCoachState, now: number) {
  const { cancelled = [], waitingDeadlines = [] } = state;
  const isUnderWay = restOfWeek(state, state.plan, now).input !== state;
  return [
    ...weeklyCoachItems(state),
    ...waitingDeadlines
      .filter(({ deadlineAt }) => !isUnderWay || Date.parse(deadlineAt) > now)
      .map(({ id, title }) => ({ id, title, kind: "waiting-deadline" as const, editable: true })),
    ...cancelled.map(({ id, title }) => ({ id, title, kind: "cancelled-event" as const, editable: false })),
  ];
}

/**
 * The items as the Coach Context has them: with their times on the student's clock, since
 * in UTC a model takes the evening for the next day, with the Unscheduled Work of a task, with
 * these deadlines that wait for an estimate, and with what is cancelled and what can be.
 */
function itemsOnStudentClock(state: WeeklyCoachState, waiting: readonly WaitingDeadline[]): WeeklyCoachItem[] {
  const { cancelled, fixedEvents, plan: { unscheduled }, settings: { timezone } } = state;
  const clock = (instant: string) => toZonedIso(instant, timezone);
  const canWait = workThatCanWait(state, unscheduled);
  const minutesLeft = new Map(unscheduled.map(({ remainingMinutes, taskId }) => [taskId, remainingMinutes]));
  const cancellable = new Set(cancelled && fixedEvents.filter(canBeCancelled).map(({ id }) => id));
  const inWeek = weeklyCoachItems(state).map((item): WeeklyCoachItem => {
    if (item.kind !== "flexible-task") {
      return {
        ...item,
        startAt: clock(item.startAt),
        endAt: clock(item.endAt),
        ...(cancellable.has(item.id) && { canCancel: true }),
      };
    }
    const minutes = minutesLeft.get(item.id);
    return {
      ...item,
      earliestStartAt: clock(item.earliestStartAt),
      deadlineAt: clock(item.deadlineAt),
      ...(minutes && { unscheduled: { minutes, canWait: canWait.has(item.id) } }),
    };
  });
  return [
    ...inWeek,
    ...waiting.map(({ deadlineAt, id, source, title }): WeeklyCoachItem =>
      ({ id, title, kind: "waiting-deadline", editable: source !== undefined, deadlineAt: clock(deadlineAt) })),
    ...sortById(cancelled ?? []).map(({ endAt, id, startAt, title }): WeeklyCoachItem =>
      ({ id, title, kind: "cancelled-event", editable: false, startAt: clock(startAt), endAt: clock(endAt) })),
  ];
}

/**
 * Identifies the week and its plan. The time is no part of it, so a proposal
 * does not go stale while the student reads it, and neither is what waits for an
 * estimate: of that, a proposal rests only on the deadline that it plans.
 *
 * The page of the version before makes the same one of the same week, or every proposal
 * would be stale there. It takes a task that the student has not made for read-only.
 */
export function weeklyStateFingerprint(state: WeeklyCoachState) {
  const items = weeklyCoachItems(state).map((item) =>
    item.kind === "flexible-task" ? { ...item, editable: item.sourceKind === "manual" } : item);
  return coachStateFingerprint({
    planner: "weekly" as const,
    settings: state.settings,
    availability: sortById(state.availability),
    items,
    plan: {
      id: state.plan.id,
      inputFingerprint: state.plan.inputFingerprint,
      blocks: sortById(state.plan.blocks),
      unscheduled: [...state.plan.unscheduled].sort((left, right) => left.taskId.localeCompare(right.taskId)),
      feasibility: state.plan.feasibility,
      metrics: state.plan.metrics,
      issues: [...state.plan.issues].sort((left, right) => left.code.localeCompare(right.code)),
    },
  });
}

/**
 * The week as the Coach sees it at `now`. In a week under way the facts cover
 * what is still ahead, apart from the scheduled minutes, which also count the
 * work that has started.
 */
export function buildWeeklyCoachContext(state: WeeklyCoachState, now: number): WeeklyCoachContext {
  const { timezone } = state.settings;
  const rest = restOfWeek(state, state.plan, now);
  const isUnderWay = rest.input !== state;
  const { horizonStartAt } = rest.input.settings;
  const planNow = planAsOf(state, state.plan, now);
  const { issues, metrics } = planNow;
  const canWait = waitingMinutes(planNow);
  const due = dueAfter(isUnderWay ? now : -Infinity, rest.input.tasks, state.waitingDeadlines ?? []);
  const waiting = due.filter(({ isWaiting }) => isWaiting);
  const leftOut = deadlinesLeftOut(waiting, state.settings, horizonStartAt);
  const loads = dayLoads(state, isUnderWay ? Date.parse(horizonStartAt) : -Infinity);
  const busiest = busiestDays(loads);
  const conflictCount = issues.filter(
    (issue) => issue.code === "fixed-event-overlap",
  ).length;
  const facts: CoachFact[] = [
    { id: "weekly.feasibility", label: "Weekly feasibility", value: verdictOf(state, planNow, horizonStartAt) },
    ...(leftOut > 0
      ? [{ id: "weekly.waiting-count", label: "Deadlines of the week that wait for an estimate and are in no plan", value: leftOut }]
      : []),
    { id: "weekly.breathing-room", label: "Weekly breathing room minutes", value: metrics.reservedMinutes },
    { id: "weekly.balance-gap", label: "Workload balance gap minutes", value: metrics.dailyFlexibleLoadSpreadMinutes },
    { id: "weekly.peak-load", label: "Most flexible work on one day", value: mostWork(state.plan, rest.input) },
    { id: "weekly.busiest-day", label: "Busiest day, by events and work together", value: busiest.days },
    { id: "weekly.busiest-day-minutes", label: "Busiest planned day minutes", value: busiest.minutes },
    ...weekdayFacts(loads, rest.input, state.plan.blocks, isUnderWay, now),
    ...deadlineFacts(due, state.settings, now),
    { id: "weekly.conflict-count", label: "Fixed-event conflicts", value: conflictCount },
    { id: "weekly.scheduled-minutes", label: "Flexible work scheduled minutes", value: metrics.scheduledMinutes },
    ...(isUnderWay
      ? [{ id: "weekly.work-ahead", label: "Flexible work still ahead minutes", value: metrics.scheduledMinutes - minutesOf(rest.started) }]
      : []),
    { id: "weekly.unscheduled-must", label: "Unscheduled Must minutes", value: metrics.unscheduledMustMinutes },
    { id: "weekly.unscheduled-should", label: "Unscheduled Should minutes", value: metrics.unscheduledShouldMinutes },
    { id: "weekly.unscheduled-could", label: "Unscheduled Could minutes", value: metrics.unscheduledCouldMinutes },
    ...(canWait > 0
      ? [{ id: "weekly.can-wait", label: "Unscheduled minutes that can wait until the week after", value: canWait }]
      : []),
    { id: "weekly.issue-codes", label: "Plan issue codes", value: problemsOf({ issues }).map((issue) => issue.code).sort() },
  ];
  return {
    planner: "weekly",
    stateFingerprint: weeklyStateFingerprint(state),
    timezone,
    ...currentTimeField(state.settings, now),
    horizonStartAt: toZonedIso(state.settings.horizonStartAt, timezone),
    horizonEndAt: toZonedIso(state.settings.horizonEndAt, timezone),
    days: namedDays(weekOf(state.settings).dates[0], 7),
    items: itemsOnStudentClock(state, waiting),
    facts,
  };
}

/** What a day of a course draft holds, one line for each meeting, in order. */
function meetingLines(items: readonly CourseCoachItem[], day: number) {
  return items
    .flatMap(({ meetings, title }) => meetings.filter((meeting) => meeting.day === day).map((meeting) => ({ ...meeting, title })))
    .sort((left, right) => left.startMinute - right.startMinute)
    .map(({ endMinute, startMinute, title }) =>
      `${formatCalendarMinute(startMinute)} to ${formatCalendarMinute(endMinute)}: ${title}`);
}

function courseFacts(analysis: CoursePlanAnalysis, items: readonly CourseCoachItem[]): CoachFact[] {
  return [
    { id: "courses.selected-count", label: "Selected courses", value: analysis.selectedCourseCount },
    { id: "courses.selected-credits", label: "Selected credits", value: analysis.selectedCredits },
    { id: "courses.conflict-count", label: "Schedule conflicts", value: analysis.conflicts.length },
    { id: "courses.busiest-day", label: "Busiest day", value: analysis.busiestDays.map((day) => WEEKDAY_NAMES[day]) },
    { id: "courses.busiest-day-minutes", label: "Busiest day occupied minutes", value: analysis.busiestDayMinutes },
    { id: "courses.lunch-pressure-days", label: "Lunch pressure days", value: analysis.lunchPressureDays.map((day) => WEEKDAY_NAMES[day]) },
    { id: "courses.tight-transitions", label: "Tight transitions", value: analysis.tightTransitions },
    ...analysis.dailyLoad.flatMap(({ day, occupiedMinutes }) => {
      const name = WEEKDAY_NAMES[day];
      const id = `courses.${name.toLowerCase()}`;
      return [
        {
          id,
          label: name,
          value: occupiedMinutes > 0 ? `${formatDuration(occupiedMinutes)} of classes and commitments` : "Nothing planned",
        },
        { id: `${id}-list`, label: `What is on ${name}`, value: meetingLines(items, day) },
      ];
    }),
  ];
}

export function buildCourseCoachContext(state: CourseCoachState): CourseCoachContext {
  const selectedCourses = sortById(state.selectedCourses).map((course) => ({
    ...structuredClone(course),
    meetings: sortedMeetings(course.meetings),
  }));
  const commitments = sortById(state.commitments).map((commitment) => ({
    ...structuredClone(commitment),
    meetings: sortedMeetings(commitment.meetings),
  }));
  const items: CourseCoachItem[] = [
    ...selectedCourses.map((course): CourseCoachItem => ({
      id: course.id,
      title: course.title,
      kind: "course-section",
      editable: false,
      code: course.code,
      section: course.section,
      credits: course.credits,
      meetings: course.meetings,
    })),
    ...commitments.map((commitment): CourseCoachItem => ({
      id: commitment.id,
      title: commitment.title,
      kind: "weekly-commitment",
      editable: true,
      meetings: commitment.meetings,
      effort: commitment.effort,
      source: commitment.source ?? null,
    })),
  ];
  const analysis = analyzeCoursePlan(selectedCourses, commitments);
  return {
    planner: "courses",
    stateFingerprint: coachStateFingerprint({
      planner: "courses" satisfies CoachPlanner,
      selectedCourses,
      commitments,
      analysis,
    }),
    items,
    facts: courseFacts(analysis, items),
  };
}
