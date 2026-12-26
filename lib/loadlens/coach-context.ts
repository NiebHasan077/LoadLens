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
} from "./types.ts";
import { DAY_NAMES } from "./calendar-display.ts";
import type { CoachItemKind, CoachPlanner } from "./coach-contracts.ts";
import { waitingMinutes } from "./later-work.ts";
import { weekOf } from "./planner-week.ts";
import { planAsOf, restOfWeek } from "./replan.ts";
import { isCommute, isRoutineEvent } from "./routines.ts";
import { problemsOf } from "./scheduler.ts";
import { minutesOf, stableHash } from "./scheduling-helpers.ts";
import { currentTimeField } from "./starting-week.ts";
import { localDate } from "./zoned-time.ts";

export type WeeklyCoachState = {
  fixedEvents: FixedEvent[];
  tasks: FlexibleTask[];
  availability: AvailabilityWindow[];
  settings: PlanningSettings;
  plan: Plan;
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

export type WeeklyCoachItem =
  | (CoachItemBase & {
      kind: "fixed-event";
      startAt: string;
      endAt: string;
      category: FixedEvent["category"];
      location: FixedEvent["location"] | null;
      sourceKind: FixedEvent["source"]["kind"];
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
    })
  | (CoachItemBase & {
      kind: "scheduled-block";
      taskId: string;
      startAt: string;
      endAt: string;
      priority: FlexibleTask["priority"] | null;
    });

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

/**
 * The days with the most planned time after `from`, and how long that is. A
 * tie names them all. Meals take up every day, so they do not count, and a
 * week that holds nothing else has no busiest day.
 */
function weeklyBusiestDays({ fixedEvents, plan, settings }: WeeklyCoachState, from: number) {
  const { dates, timeZone } = weekOf(settings);
  const events = fixedEvents.filter((event) => !isRoutineEvent(event) || isCommute(event));
  const minutes = dates.map((date) => [...events, ...plan.blocks]
    .filter(({ startAt }) => localDate(startAt, timeZone) === date)
    .reduce((sum, { endAt, startAt }) =>
      sum + Math.max(0, Date.parse(endAt) - Math.max(Date.parse(startAt), from)) / 60_000, 0));
  const most = Math.max(...minutes);
  return { days: DAY_NAMES.filter((_, day) => most > 0 && minutes[day] === most), minutes: most };
}

export function weeklyFixedEventEditable(event: FixedEvent) {
  return event.source.kind === "manual";
}

export function weeklyFlexibleTaskEditable(task: FlexibleTask) {
  return task.source.kind === "manual";
}

/** The week's events, tasks and planned blocks as the Coach names them. */
export function weeklyCoachItems(state: WeeklyCoachState): WeeklyCoachItem[] {
  const taskById = new Map(state.tasks.map((task) => [task.id, task]));
  return [
    ...sortById(state.fixedEvents).map((event): WeeklyCoachItem => ({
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
    ...sortById(state.tasks).map((task): WeeklyCoachItem => ({
      id: task.id,
      title: task.title,
      kind: "flexible-task",
      editable: weeklyFlexibleTaskEditable(task),
      earliestStartAt: task.earliestStartAt,
      deadlineAt: task.deadlineAt,
      estimatedMinutes: task.estimatedMinutes,
      priority: task.priority,
      splitting: structuredClone(task.splitting),
      preferredLocation: task.preferredLocation ?? null,
      sourceKind: task.source.kind,
    })),
    ...sortById(state.plan.blocks).map((block): WeeklyCoachItem => ({
      id: block.id,
      title: taskById.get(block.taskId)?.title ?? "Scheduled work",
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
 * Identifies the week and its plan. The time is no part of it, so a proposal
 * does not go stale while the student reads it.
 */
export function weeklyStateFingerprint(state: WeeklyCoachState) {
  return coachStateFingerprint({
    planner: "weekly" as const,
    settings: state.settings,
    availability: sortById(state.availability),
    items: weeklyCoachItems(state),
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
  const rest = restOfWeek(state, state.plan, now);
  const isUnderWay = rest.input !== state;
  const { feasibility, issues, metrics, unscheduled } = planAsOf(state, state.plan, now);
  const waiting = waitingMinutes({ metrics, unscheduled });
  const busiest = weeklyBusiestDays(
    state,
    isUnderWay ? Date.parse(rest.input.settings.horizonStartAt) : -Infinity,
  );
  const conflictCount = issues.filter(
    (issue) => issue.code === "fixed-event-overlap",
  ).length;
  const facts: CoachFact[] = [
    { id: "weekly.feasibility", label: "Weekly feasibility", value: feasibility },
    { id: "weekly.breathing-room", label: "Weekly breathing room minutes", value: metrics.reservedMinutes },
    { id: "weekly.balance-gap", label: "Workload balance gap minutes", value: metrics.dailyFlexibleLoadSpreadMinutes },
    { id: "weekly.peak-load", label: "Peak daily flexible minutes", value: metrics.peakDailyFlexibleMinutes },
    { id: "weekly.busiest-day", label: "Busiest planned day", value: busiest.days },
    { id: "weekly.busiest-day-minutes", label: "Busiest planned day minutes", value: busiest.minutes },
    { id: "weekly.conflict-count", label: "Fixed-event conflicts", value: conflictCount },
    { id: "weekly.scheduled-minutes", label: "Flexible work scheduled minutes", value: metrics.scheduledMinutes },
    ...(isUnderWay
      ? [{ id: "weekly.work-ahead", label: "Flexible work still ahead minutes", value: metrics.scheduledMinutes - minutesOf(rest.started) }]
      : []),
    { id: "weekly.unscheduled-must", label: "Unscheduled Must minutes", value: metrics.unscheduledMustMinutes },
    { id: "weekly.unscheduled-should", label: "Unscheduled Should minutes", value: metrics.unscheduledShouldMinutes },
    { id: "weekly.unscheduled-could", label: "Unscheduled Could minutes", value: metrics.unscheduledCouldMinutes },
    ...(waiting > 0
      ? [{ id: "weekly.can-wait", label: "Unscheduled minutes that can wait until the week after", value: waiting }]
      : []),
    { id: "weekly.issue-codes", label: "Plan issue codes", value: problemsOf({ issues }).map((issue) => issue.code).sort() },
  ];
  return {
    planner: "weekly",
    stateFingerprint: weeklyStateFingerprint(state),
    timezone: state.settings.timezone,
    ...currentTimeField(state.settings, now),
    horizonStartAt: state.settings.horizonStartAt,
    horizonEndAt: state.settings.horizonEndAt,
    items: weeklyCoachItems(state),
    facts,
  };
}

function courseFacts(analysis: CoursePlanAnalysis): CoachFact[] {
  return [
    { id: "courses.selected-count", label: "Selected courses", value: analysis.selectedCourseCount },
    { id: "courses.selected-credits", label: "Selected credits", value: analysis.selectedCredits },
    { id: "courses.conflict-count", label: "Schedule conflicts", value: analysis.conflicts.length },
    { id: "courses.busiest-day", label: "Busiest day", value: analysis.busiestDays.map((day) => WEEKDAY_NAMES[day]) },
    { id: "courses.busiest-day-minutes", label: "Busiest day occupied minutes", value: analysis.busiestDayMinutes },
    { id: "courses.lunch-pressure-days", label: "Lunch pressure days", value: analysis.lunchPressureDays.map((day) => WEEKDAY_NAMES[day]) },
    { id: "courses.tight-transitions", label: "Tight transitions", value: analysis.tightTransitions },
    { id: "courses.daily-load", label: "Daily occupied minutes", value: analysis.dailyLoad.map((day) => day.occupiedMinutes) },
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
    facts: courseFacts(analysis),
  };
}
