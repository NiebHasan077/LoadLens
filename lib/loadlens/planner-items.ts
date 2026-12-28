import type {
  CourseSection,
  WeeklyCommitment,
  WeeklyEffort,
  WeeklyMeeting,
  WeekdayIndex,
} from "./course-planner.ts";
import { isWithinAWeek } from "./planner-week.ts";
import { SLOT_MS } from "./scheduling-helpers.ts";
import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  Plan,
  PlanIssue,
  PlanMetrics,
  PlanningSettings,
  ScheduledTaskBlock,
  SchedulingInput,
  SourceReference,
  UnscheduledWork,
} from "./types.ts";
import { parsePlanWishes } from "./wishes.ts";
import { isClockTime, isDate, zonedIso } from "./zoned-time.ts";

// What each item of a planner may hold. The forms keep to these limits, and
// the parsers check what arrives from outside the page: an AI request and a
// Planner Copy. Each returns a copy with only the fields it knows, or throws.

export const LONGEST_TITLE = 120;
export const LONGEST_TASK_MINUTES = 24 * 60;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A text that says something, exactly as it arrived: a Coach proposal carries
 * the fingerprint of the state, which must stay the browser's own.
 */
export function text(value: unknown, field: string, maximum = 160) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`${field} is invalid`);
  }
  return value;
}

function optionalText(value: unknown, field: string, maximum = 160) {
  if (value === undefined) return undefined;
  return text(value, field, maximum);
}

/**
 * An instant with its offset, on a day that the calendar has. Date.parse alone
 * takes texts that other date code cannot, and reads February 30 as March 2.
 */
const INSTANT = /^(20\d\d-\d\d-\d\d)T\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)$/;

export function timestamp(value: unknown, field: string) {
  const parsed = text(value, field, 80);
  const [, date] = INSTANT.exec(parsed) ?? [];
  if (!date || !isDate(date) || !Number.isFinite(Date.parse(parsed))) {
    throw new Error(`${field} is invalid`);
  }
  return parsed;
}

/** A date and time with no offset, as a model may write them although it is asked for one. */
const CLOCK_READING = /^(20\d\d-\d\d-\d\d)T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?$/;

/**
 * A time that a model wrote, as an instant. Without an offset it is a time on
 * the student's own clock, where Date.parse would read it on the server's.
 */
export function modelTime(value: string, timeZone: string, field: string) {
  const [, date, time] = CLOCK_READING.exec(value) ?? [];
  return date && isDate(date) && isClockTime(time)
    ? zonedIso(date, time, timeZone)
    : timestamp(value, field);
}

/** One instant, or two with a slash between them. */
function timeOrInterval(value: unknown, field: string) {
  const parsed = text(value, field, 160);
  const instants = parsed.split("/");
  if (instants.length > 2) throw new Error(`${field} is invalid`);
  instants.forEach((instant) => timestamp(instant, field));
  return parsed;
}

export function finiteNumber(value: unknown, field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${field} is invalid`);
  }
  return value;
}

export function integer(value: unknown, field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = finiteNumber(value, field, minimum, maximum);
  if (!Number.isInteger(parsed)) throw new Error(`${field} is invalid`);
  return parsed;
}

export function oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw new Error(`${field} is invalid`);
  }
  return value as T;
}

function assertTimeRange(startAt: string, endAt: string, field: string) {
  if (Date.parse(startAt) >= Date.parse(endAt)) throw new Error(`${field} has an invalid time range`);
}

export function assertUniqueIds(items: readonly { id: string }[], field: string) {
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw new Error(`${field} contains duplicate ids`);
  }
}

export function parseSource(value: unknown): SourceReference {
  if (!isRecord(value)) throw new Error("Source is invalid");
  const source: SourceReference = {
    kind: oneOf(value.kind, ["mock-university", "mock-canvas", "calendar", "syllabus", "manual"] as const, "Source kind"),
    label: text(value.label, "Source label", 120),
  };
  const calendarId = optionalText(value.calendarId, "Source calendar id", 120);
  const externalId = optionalText(value.externalId, "Source external id", 120);
  const externalTime = value.externalTime === undefined
    ? undefined
    : timeOrInterval(value.externalTime, "Source external time");
  const importedAt = value.importedAt === undefined
    ? undefined
    : timestamp(value.importedAt, "Source import time");
  if (externalId) source.externalId = externalId;
  if (externalTime) source.externalTime = externalTime;
  if (calendarId) source.calendarId = calendarId;
  if (importedAt) source.importedAt = importedAt;
  if (value.isCalledOff === true) source.isCalledOff = true;
  return source;
}

export function parseFixedEvent(value: unknown): FixedEvent {
  if (!isRecord(value)) throw new Error("Fixed event is invalid");
  const startAt = timestamp(value.startAt, "Fixed event start");
  const endAt = timestamp(value.endAt, "Fixed event end");
  assertTimeRange(startAt, endAt, "Fixed event");
  const event: FixedEvent = {
    id: text(value.id, "Fixed event id", 120),
    title: text(value.title, "Fixed event title", LONGEST_TITLE),
    startAt,
    endAt,
    category: oneOf(
      value.category,
      ["class", "work", "exam", "meeting", "personal", "travel"] as const,
      "Fixed event category",
    ),
    source: parseSource(value.source),
  };
  if (value.location !== undefined) {
    event.location = oneOf(
      value.location,
      ["campus", "home", "off-campus", "online"] as const,
      "Fixed event location",
    );
  }
  return event;
}

export function parseFlexibleTask(value: unknown): FlexibleTask {
  if (!isRecord(value) || !isRecord(value.splitting)) throw new Error("Flexible task is invalid");
  const earliestStartAt = timestamp(value.earliestStartAt, "Task earliest start");
  const deadlineAt = timestamp(value.deadlineAt, "Task deadline");
  assertTimeRange(earliestStartAt, deadlineAt, "Flexible task");
  if (typeof value.splitting.allowed !== "boolean") throw new Error("Task splitting is invalid");
  const splitting: FlexibleTask["splitting"] = value.splitting.allowed
    ? {
        allowed: true,
        minimumBlockMinutes: integer(
          value.splitting.minimumBlockMinutes,
          "Task minimum block",
          15,
          LONGEST_TASK_MINUTES,
        ),
      }
    : { allowed: false };
  const task: FlexibleTask = {
    id: text(value.id, "Task id", 120),
    title: text(value.title, "Task title", LONGEST_TITLE),
    earliestStartAt,
    deadlineAt,
    estimatedMinutes: integer(value.estimatedMinutes, "Task estimate", 15, LONGEST_TASK_MINUTES),
    priority: oneOf(value.priority, ["must", "should", "could"] as const, "Task priority"),
    splitting,
    source: parseSource(value.source),
    estimateConfirmed: value.estimateConfirmed === true,
  };
  if (typeof value.estimateConfirmed !== "boolean") throw new Error("Task estimate status is invalid");
  if (value.preferredLocation !== undefined) {
    task.preferredLocation = oneOf(
      value.preferredLocation,
      ["campus", "home", "off-campus", "online"] as const,
      "Task location",
    );
  }
  return task;
}

export function parseAvailability(value: unknown): AvailabilityWindow {
  if (!isRecord(value)) throw new Error("Availability window is invalid");
  const startAt = timestamp(value.startAt, "Availability start");
  const endAt = timestamp(value.endAt, "Availability end");
  assertTimeRange(startAt, endAt, "Availability window");
  return {
    id: text(value.id, "Availability id", 120),
    startAt,
    endAt,
    preference: oneOf(value.preference, ["allowed", "preferred"] as const, "Availability preference"),
  };
}

/** The time that is planned: up to seven days, in the student's time zone. */
export function parseHorizon(value: unknown) {
  if (!isRecord(value)) throw new Error("Planning horizon is invalid");
  const horizonStartAt = timestamp(value.horizonStartAt, "Horizon start");
  const horizonEndAt = timestamp(value.horizonEndAt, "Horizon end");
  assertTimeRange(horizonStartAt, horizonEndAt, "Planning horizon");
  if (!isWithinAWeek({ horizonStartAt, horizonEndAt })) {
    throw new Error("Planning horizon is longer than a week");
  }
  return { timezone: text(value.timezone, "Timezone", 80), horizonStartAt, horizonEndAt };
}

export function parseSettings(value: unknown): PlanningSettings {
  if (!isRecord(value)) throw new Error("Planning settings are invalid");
  return {
    ...parseHorizon(value),
    capacityReservePercent: finiteNumber(value.capacityReservePercent, "Capacity reserve", 0, 80),
    defaultTravelBufferMinutes: integer(value.defaultTravelBufferMinutes, "Travel buffer", 0, 240),
    workRhythm: oneOf(value.workRhythm, ["early-bird", "flexible", "night-owl"] as const, "Work rhythm"),
  };
}

/** The work of a week and the time for it, as a page sends them. */
export function parseSchedulingInput(value: unknown): SchedulingInput {
  if (
    !isRecord(value) ||
    !Array.isArray(value.fixedEvents) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.availability)
  ) {
    throw new Error("Scheduling input is invalid");
  }
  const fixedEvents = value.fixedEvents.map(parseFixedEvent);
  const tasks = value.tasks.map(parseFlexibleTask);
  const availability = value.availability.map(parseAvailability);
  assertUniqueIds([...fixedEvents, ...tasks], "Planner items");
  assertUniqueIds(availability, "Availability windows");
  return { fixedEvents, tasks, availability, settings: parseSettings(value.settings) };
}

function parsePlanMetrics(value: unknown): PlanMetrics {
  if (!isRecord(value)) throw new Error("Plan metrics are invalid");
  const fields = [
    "availableMinutes",
    "reservedMinutes",
    "scheduledMinutes",
    "unscheduledMustMinutes",
    "unscheduledShouldMinutes",
    "unscheduledCouldMinutes",
    "softPreferenceViolations",
    "peakDailyFlexibleMinutes",
    "dailyFlexibleLoadSpreadMinutes",
    "dailyFlexibleAverageMinutes",
    "activeFlexibleDays",
    "workRhythmViolations",
  ] as const satisfies readonly (keyof PlanMetrics)[];
  return Object.fromEntries(
    fields.map((field) => [field, finiteNumber(value[field], `Plan metric ${field}`)]),
  ) as PlanMetrics;
}

export function parsePlanBlock(value: unknown): ScheduledTaskBlock {
  if (!isRecord(value)) throw new Error("Scheduled block is invalid");
  const startAt = timestamp(value.startAt, "Scheduled block start");
  const endAt = timestamp(value.endAt, "Scheduled block end");
  assertTimeRange(startAt, endAt, "Scheduled block");
  // What is left of its task once it has begun must still be planned in quarter hours.
  if (![startAt, endAt].every((time) => Date.parse(time) % SLOT_MS === 0)) {
    throw new Error("Scheduled block is off the quarter hour");
  }
  return {
    id: text(value.id, "Scheduled block id", 120),
    taskId: text(value.taskId, "Scheduled block task id", 120),
    startAt,
    endAt,
  };
}

export function parseUnscheduled(value: unknown): UnscheduledWork {
  if (!isRecord(value)) throw new Error("Unscheduled work is invalid");
  return {
    taskId: text(value.taskId, "Unscheduled task id", 120),
    remainingMinutes: integer(value.remainingMinutes, "Unscheduled minutes", 1, LONGEST_TASK_MINUTES),
    reason: oneOf(
      value.reason,
      ["no-capacity-before-deadline", "no-contiguous-block", "hard-constraint-conflict"] as const,
      "Unscheduled reason",
    ),
  };
}

function parsePlanIssue(value: unknown): PlanIssue {
  if (!isRecord(value) || !Array.isArray(value.relatedIds)) throw new Error("Plan issue is invalid");
  const issue: PlanIssue = {
    code: oneOf(
      value.code,
      ["fixed-event-overlap", "must-work-unscheduled", "should-work-unscheduled", "capacity-reserve-consumed", "soft-preference-violated"] as const,
      "Plan issue code",
    ),
    severity: oneOf(value.severity, ["info", "warning", "error"] as const, "Plan issue severity"),
    relatedIds: value.relatedIds.map((id) => text(id, "Related id", 120)),
  };
  if (value.minutes !== undefined) issue.minutes = integer(value.minutes, "Issue minutes", 0, 100_000);
  return issue;
}

export function parsePlan(value: unknown): Plan {
  if (
    !isRecord(value) ||
    !Array.isArray(value.blocks) ||
    !Array.isArray(value.unscheduled) ||
    !Array.isArray(value.issues)
  ) {
    throw new Error("Plan is invalid");
  }
  const blocks = value.blocks.map(parsePlanBlock);
  assertUniqueIds(blocks, "Scheduled blocks");
  const wishes = value.wishes === undefined ? undefined : parsePlanWishes(value.wishes);
  return {
    id: text(value.id, "Plan id", 160),
    status: oneOf(value.status, ["proposed", "accepted"] as const, "Plan status"),
    generatedAt: timestamp(value.generatedAt, "Plan generation time"),
    inputFingerprint: text(value.inputFingerprint, "Plan fingerprint", 240),
    blocks,
    unscheduled: value.unscheduled.map(parseUnscheduled),
    feasibility: oneOf(value.feasibility, ["feasible", "at-risk", "infeasible"] as const, "Plan feasibility"),
    metrics: parsePlanMetrics(value.metrics),
    issues: value.issues.map(parsePlanIssue),
    ...(wishes && { wishes }),
  };
}

function parseMeeting(value: unknown): WeeklyMeeting {
  if (!isRecord(value)) throw new Error("Weekly meeting is invalid");
  const day = integer(value.day, "Meeting day", 0, 4) as WeekdayIndex;
  const startMinute = integer(value.startMinute, "Meeting start", 0, 1_439);
  const endMinute = integer(value.endMinute, "Meeting end", 1, 1_440);
  if (startMinute >= endMinute) throw new Error("Meeting time range is invalid");
  return { day, startMinute, endMinute };
}

export function parseCourse(value: unknown): CourseSection {
  if (!isRecord(value) || !Array.isArray(value.meetings) || value.meetings.length > 10) {
    throw new Error("Course section is invalid");
  }
  return {
    id: text(value.id, "Course id", 120),
    code: text(value.code, "Course code", 40),
    title: text(value.title, "Course title", 120),
    section: text(value.section, "Course section", 40),
    credits: finiteNumber(value.credits, "Course credits", 0, 12),
    meetings: value.meetings.map(parseMeeting),
  };
}

export function parseCommitment(value: unknown): WeeklyCommitment {
  if (
    !isRecord(value) ||
    !Array.isArray(value.meetings) ||
    value.meetings.length === 0 ||
    value.meetings.length > 5
  ) {
    throw new Error("Weekly commitment is invalid");
  }
  const commitment: WeeklyCommitment = {
    id: text(value.id, "Commitment id", 120),
    title: text(value.title, "Commitment title", LONGEST_TITLE),
    meetings: value.meetings.map(parseMeeting),
    effort: oneOf(value.effort, ["light", "moderate", "high"] as const, "Commitment effort") as WeeklyEffort,
  };
  if (value.source !== undefined) {
    commitment.source = oneOf(value.source, ["sample", "student"] as const, "Commitment source");
  }
  return commitment;
}
