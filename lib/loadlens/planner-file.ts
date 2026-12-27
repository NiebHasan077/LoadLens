import { MOST_DECISIONS } from "./calendar-decisions.ts";
import {
  PLANNER_STATE_SCHEMA_VERSION,
  type CoursePlannerSnapshot,
  type Handover,
  type PlannedWeek,
  type PlannerStateScope,
  type WeeklyPlannerSnapshot,
} from "./persistence.ts";
import {
  assertUniqueIds,
  integer,
  isRecord,
  LONGEST_TITLE,
  oneOf,
  parseCommitment,
  parseFixedEvent,
  parseFlexibleTask,
  parsePlan,
  parseSettings,
  parseSource,
  text,
  timestamp,
} from "./planner-items.ts";
import { weekOf } from "./planner-week.ts";
import { isRoutineEvent, withRoutines, type RoutineExceptions } from "./routines.ts";
import { assertPlannable } from "./scheduler.ts";
import type { FixedEvent, FlexibleTask, ImportedTaskDraft, Plan, PlanningSettings } from "./types.ts";
import { eventsWithCancelled } from "./week-events.ts";
import { LONGEST_WISHES } from "./wishes.ts";
import { addDays, browserTimeZone, isDate, isTimeZone, localDate, weekDates } from "./zoned-time.ts";

// A Planner Copy: what one planner shows, in a file that belongs to the
// student. What a file holds is saved and shown again on every visit, so one
// that is damaged or made by hand must not get past the checks here.

/** What each planner saves, in a file as on the server. */
export type PlannerStates = { courses: CoursePlannerSnapshot; weekly: WeeklyPlannerSnapshot };

const APP = "LoadLens";
/** In bytes. A state from a file of this size still fits into a save. */
export const LARGEST_PLANNER_FILE = 599_000;

const NOT_A_COPY = "This file is not a copy that LoadLens saved.";
const DAMAGED = "This copy is damaged, so nothing was loaded.";
const NEWER =
  "This copy comes from a newer LoadLens. Reload this page, then load the copy again.";

function parseWholeWeek(value: unknown): PlanningSettings {
  const settings = parseSettings(value);
  const { horizonEndAt, horizonStartAt, timezone } = settings;
  // This throws for a time zone that Intl does not know.
  const { dates } = weekOf(settings);
  if (localDate(horizonStartAt, timezone) !== dates[0] || localDate(horizonEndAt, timezone) !== dates[6]) {
    throw new Error("Planning horizon is not a whole week");
  }
  return settings;
}

function parseRoutineExceptions(value: unknown): RoutineExceptions {
  if (!isRecord(value)) throw new Error("Routine exceptions are invalid");
  return Object.fromEntries(Object.entries(value).map(([id, changed]) => {
    const event = changed === null ? null : parseFixedEvent(changed);
    if (!isRoutineEvent({ id }) || (event && event.id !== id)) {
      throw new Error("Routine exception is invalid");
    }
    return [id, event];
  }));
}

function parseDraft(value: unknown): ImportedTaskDraft {
  if (!isRecord(value)) throw new Error("Task draft is invalid");
  return {
    id: text(value.id, "Draft id", 120),
    title: text(value.title, "Draft title", LONGEST_TITLE),
    deadlineAt: timestamp(value.deadlineAt, "Draft deadline"),
    source: parseSource(value.source),
    confirmationState: oneOf(
      value.confirmationState,
      ["estimate-needed", "ready-for-confirmation"] as const,
      "Draft state",
    ),
  };
}

/** The plan of these tasks in this week. */
function parsePlanOf(value: unknown, tasks: FlexibleTask[], settings: PlanningSettings): Plan {
  const plan = parsePlan(value);
  const isKnown = ({ taskId }: { taskId: string }) => tasks.some(({ id }) => id === taskId);
  const isInWeek = ({ endAt, startAt }: { endAt: string; startAt: string }) =>
    Date.parse(startAt) >= Date.parse(settings.horizonStartAt)
    && Date.parse(endAt) <= Date.parse(settings.horizonEndAt);
  if (![...plan.blocks, ...plan.unscheduled].every(isKnown) || !plan.blocks.every(isInWeek)) {
    throw new Error("Plan does not belong to its week");
  }
  return plan;
}

function orNull<T>(value: unknown, parse: (value: unknown) => T) {
  return value === null ? null : parse(value);
}

function parseEvents(value: unknown): FixedEvent[] {
  if (!Array.isArray(value)) throw new Error("Week is invalid");
  return value.map(parseFixedEvent);
}

/** One week. The drafts beside it become its tasks under the ids that they have. */
function parseWeek(value: unknown, drafts: ImportedTaskDraft[]): PlannedWeek {
  if (!isRecord(value) || !Array.isArray(value.tasks)) throw new Error("Week is invalid");
  const settings = parseWholeWeek(value.settings);
  const coreFixedEvents = parseEvents(value.coreFixedEvents);
  const cancelled = value.cancelled === undefined ? undefined : parseEvents(value.cancelled);
  const events = eventsWithCancelled({ cancelled, coreFixedEvents });
  const routineExceptions = parseRoutineExceptions(value.routineExceptions);
  const tasks = value.tasks.map(parseFlexibleTask);
  assertUniqueIds([...events, ...tasks, ...drafts], "Week");
  if (events.some(isRoutineEvent)) throw new Error("Fixed event has a routine's id");

  const fixedEvents = withRoutines(coreFixedEvents, routineExceptions, weekOf(settings));
  assertPlannable({ fixedEvents, tasks, availability: [], settings });
  const wishes = value.wishes === undefined ? undefined : text(value.wishes, "Wishes", LONGEST_WISHES);
  return {
    settings,
    coreFixedEvents,
    ...(cancelled && { cancelled }),
    routineExceptions,
    tasks,
    plan: parsePlanOf(value.plan, tasks, settings),
    acceptedPlan: orNull(value.acceptedPlan, parsePlan),
    planSource: oneOf(value.planSource, ["deterministic", "claude"] as const, "Plan source"),
    ...(value.localPlan !== undefined && { localPlan: parsePlanOf(value.localPlan, tasks, settings) }),
    ...(wishes && { wishes }),
  };
}

/** What belongs to no week: the drafts, and what the student has decided about their Canvas calendar. */
function parseShared(value: Record<string, unknown>): Pick<WeeklyPlannerSnapshot, "calendarDecisions" | "drafts"> {
  const { calendarDecisions, drafts } = value;
  if (!Array.isArray(drafts)) throw new Error("Planner is invalid");
  if (calendarDecisions === undefined) return { drafts: drafts.map(parseDraft) };
  if (!Array.isArray(calendarDecisions) || calendarDecisions.length > MOST_DECISIONS) {
    throw new Error("Calendar decisions are invalid");
  }
  return {
    drafts: drafts.map(parseDraft),
    calendarDecisions: calendarDecisions.map((decision) => text(decision, "Calendar decision", 200)),
  };
}

/** The planned work of the week before `week` that can come back into it, where it becomes a task under its id. */
function parseDoneWork(value: unknown, week: PlannedWeek, drafts: ImportedTaskDraft[]) {
  if (!Array.isArray(value)) throw new Error("Hand-over is invalid");
  const work = value.map(parseFlexibleTask);
  assertUniqueIds([...eventsWithCancelled(week), ...work, ...drafts], "Hand-over");
  assertPlannable({ fixedEvents: [], tasks: work, availability: [], settings: week.settings });
  return work;
}

/** How this week took the place of the one before it. */
function parseHandover(value: unknown, week: PlannedWeek, drafts: ImportedTaskDraft[]): Handover {
  const { done, doneWork, endedWeek, isPlanned, oneOff, repeated, stillToDo, tooLate } = isRecord(value) ? value : {};
  if (!isRecord(endedWeek) || !Array.isArray(endedWeek.dates) || typeof isPlanned !== "boolean") {
    throw new Error("Hand-over is invalid");
  }
  const monday = text(endedWeek.dates[0], "Monday");
  const timeZone = text(endedWeek.timeZone, "Time zone");
  if (!isDate(monday) || !isTimeZone(timeZone)) throw new Error("Ended week is invalid");
  const titlesOf = (titles: unknown) => {
    if (!Array.isArray(titles)) throw new Error("Hand-over is invalid");
    return titles.map((title) => text(title, "Title", LONGEST_TITLE));
  };
  return {
    endedWeek: { dates: weekDates(monday), timeZone },
    isPlanned,
    repeated: titlesOf(repeated),
    stillToDo: titlesOf(stillToDo),
    done: titlesOf(done),
    ...(doneWork !== undefined && { doneWork: parseDoneWork(doneWork, week, drafts) }),
    tooLate: titlesOf(tooLate),
    oneOff: titlesOf(oneOff),
  };
}

/** The current week and, where the student has planned it, the next one. */
function parseWeeks(value: unknown): WeeklyPlannerSnapshot {
  if (!isRecord(value)) throw new Error("Planner is invalid");
  const shared = parseShared(value);
  const current = parseWeek(value, shared.drafts);
  const week = {
    ...current,
    ...(value.handover !== undefined && { handover: parseHandover(value.handover, current, shared.drafts) }),
  };
  if (value.nextWeek === undefined) return { ...week, ...shared };
  const nextWeek = parseWeek(value.nextWeek, shared.drafts);
  const { dates: [monday], timeZone } = weekOf(week.settings);
  const next = weekOf(nextWeek.settings);
  if (next.dates[0] !== addDays(monday, 7) || next.timeZone !== timeZone) {
    throw new Error("Next week does not follow the current one");
  }
  return { ...week, ...shared, nextWeek };
}

function parseCourseDraft(value: unknown): CoursePlannerSnapshot {
  if (!isRecord(value) || !Array.isArray(value.selectedIds) || !Array.isArray(value.commitments)) {
    throw new Error("Course draft is invalid");
  }
  const selectedIds = value.selectedIds.map((id) => text(id, "Course id", 120));
  const commitments = value.commitments.map(parseCommitment);
  assertUniqueIds([...selectedIds.map((id) => ({ id })), ...commitments], "Course draft");
  return { selectedIds, commitments };
}

const PLANNERS: {
  [S in PlannerStateScope]: {
    contents: string;
    fileName: (state: PlannerStates[S], now: number) => string;
    parse: (value: unknown) => PlannerStates[S];
    title: string;
  };
} = {
  weekly: {
    contents: "a week",
    fileName: ({ settings }) => `loadlens-week-${weekOf(settings).dates[0]}.json`,
    parse: parseWeeks,
    title: "Weekly planner",
  },
  courses: {
    contents: "a course draft",
    fileName: (_, now) => `loadlens-courses-${localDate(now, browserTimeZone())}.json`,
    parse: parseCourseDraft,
    title: "Course planner",
  },
};

/** The file that holds what a planner shows. */
export function plannerFile<S extends PlannerStateScope>(planner: S, state: PlannerStates[S], now: number) {
  return {
    name: PLANNERS[planner].fileName(state, now),
    text: JSON.stringify({
      app: APP,
      planner,
      schemaVersion: PLANNER_STATE_SCHEMA_VERSION,
      savedAt: new Date(now).toISOString(),
      state,
    }),
  };
}

/** What a file holds for this planner, or why it cannot be loaded, in words for the student. */
export function readPlannerFile<S extends PlannerStateScope>(
  planner: S,
  contents: string,
): { state: PlannerStates[S] } | { problem: string } {
  let file: unknown;
  try {
    file = JSON.parse(contents);
  } catch {
    return { problem: NOT_A_COPY };
  }
  if (!isRecord(file) || file.app !== APP) return { problem: NOT_A_COPY };
  try {
    const version = integer(file.schemaVersion, "Version", PLANNER_STATE_SCHEMA_VERSION);
    if (version > PLANNER_STATE_SCHEMA_VERSION) return { problem: NEWER };
    const holds = oneOf(file.planner, ["courses", "weekly"] as const, "Planner");
    if (holds !== planner) {
      const other = PLANNERS[holds];
      return { problem: `This copy holds ${other.contents}. Load it in the ${other.title}.` };
    }
    return { state: PLANNERS[planner].parse(file.state) };
  } catch {
    return { problem: DAMAGED };
  }
}
