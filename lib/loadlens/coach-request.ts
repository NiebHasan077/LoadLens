import type {
  CourseCoachState,
  WeeklyCoachState,
} from "./coach-context.ts";
import {
  COACH_MAX_CONTEXT_ITEMS,
  COACH_MAX_MESSAGES,
  trimCoachMessages,
  type CoachItemKind,
  type CoachMessage,
  type CoachPlanner,
} from "./coach-contracts.ts";
import type {
  CourseSection,
  WeeklyCommitment,
  WeeklyEffort,
  WeeklyMeeting,
  WeekdayIndex,
} from "./course-planner.ts";
import { isWithinAWeek } from "./planner-week.ts";
import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  Plan,
  PlanIssue,
  PlanMetrics,
  PlanningSettings,
  ScheduledTaskBlock,
  SourceReference,
  UnscheduledWork,
} from "./types.ts";

export type CoachSelectedTarget = {
  kind: CoachItemKind;
  id: string;
};

type CoachRequestBase = {
  message: string;
  recentMessages: CoachMessage[];
  selectedTarget: CoachSelectedTarget | null;
};

export type WeeklyCoachRequest = CoachRequestBase & {
  planner: "weekly";
  state: WeeklyCoachState;
};

export type CourseCoachRequest = CoachRequestBase & {
  planner: "courses";
  state: CourseCoachState;
};

export type CoachRequest = WeeklyCoachRequest | CourseCoachRequest;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

/**
 * A text that says something, exactly as sent: a proposal carries the
 * fingerprint of this state, which must stay the browser's own.
 */
function text(value: unknown, field: string, maximum = 160) {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    throw new Error(`${field} is invalid`);
  }
  return value;
}

function optionalText(value: unknown, field: string, maximum = 160) {
  if (value === undefined) return undefined;
  return text(value, field, maximum);
}

function timestamp(value: unknown, field: string) {
  const parsed = text(value, field, 80);
  if (!Number.isFinite(Date.parse(parsed))) throw new Error(`${field} is invalid`);
  return parsed;
}

function finiteNumber(value: unknown, field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${field} is invalid`);
  }
  return value;
}

function integer(value: unknown, field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = finiteNumber(value, field, minimum, maximum);
  if (!Number.isInteger(parsed)) throw new Error(`${field} is invalid`);
  return parsed;
}

function oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T {
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw new Error(`${field} is invalid`);
  }
  return value as T;
}

function assertTimeRange(startAt: string, endAt: string, field: string) {
  if (Date.parse(startAt) >= Date.parse(endAt)) throw new Error(`${field} has an invalid time range`);
}

function assertUniqueIds(items: readonly { id: string }[], field: string) {
  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw new Error(`${field} contains duplicate ids`);
  }
}

function parseSource(value: unknown): SourceReference {
  if (!isRecord(value)) throw new Error("Source is invalid");
  const source: SourceReference = {
    kind: oneOf(value.kind, ["mock-university", "mock-canvas", "calendar", "manual"] as const, "Source kind"),
    label: text(value.label, "Source label", 120),
  };
  const externalId = optionalText(value.externalId, "Source external id", 120);
  const importedAt = value.importedAt === undefined
    ? undefined
    : timestamp(value.importedAt, "Source import time");
  if (externalId) source.externalId = externalId;
  if (importedAt) source.importedAt = importedAt;
  return source;
}

function parseFixedEvent(value: unknown): FixedEvent {
  if (!isRecord(value)) throw new Error("Fixed event is invalid");
  const startAt = timestamp(value.startAt, "Fixed event start");
  const endAt = timestamp(value.endAt, "Fixed event end");
  assertTimeRange(startAt, endAt, "Fixed event");
  const event: FixedEvent = {
    id: text(value.id, "Fixed event id", 120),
    title: text(value.title, "Fixed event title", 120),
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

function parseFlexibleTask(value: unknown): FlexibleTask {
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
          1_440,
        ),
      }
    : { allowed: false };
  const task: FlexibleTask = {
    id: text(value.id, "Task id", 120),
    title: text(value.title, "Task title", 120),
    earliestStartAt,
    deadlineAt,
    estimatedMinutes: integer(value.estimatedMinutes, "Task estimate", 15, 1_440),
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

function parseAvailability(value: unknown): AvailabilityWindow {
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

function parseSettings(value: unknown): PlanningSettings {
  if (!isRecord(value)) throw new Error("Planning settings are invalid");
  const horizonStartAt = timestamp(value.horizonStartAt, "Horizon start");
  const horizonEndAt = timestamp(value.horizonEndAt, "Horizon end");
  assertTimeRange(horizonStartAt, horizonEndAt, "Planning horizon");
  if (!isWithinAWeek({ horizonStartAt, horizonEndAt })) {
    throw new Error("Planning horizon is longer than a week");
  }
  return {
    timezone: text(value.timezone, "Timezone", 80),
    horizonStartAt,
    horizonEndAt,
    capacityReservePercent: finiteNumber(value.capacityReservePercent, "Capacity reserve", 0, 80),
    defaultTravelBufferMinutes: integer(value.defaultTravelBufferMinutes, "Travel buffer", 0, 240),
    workRhythm: oneOf(value.workRhythm, ["early-bird", "flexible", "night-owl"] as const, "Work rhythm"),
  };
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

function parsePlanBlock(value: unknown): ScheduledTaskBlock {
  if (!isRecord(value)) throw new Error("Scheduled block is invalid");
  const startAt = timestamp(value.startAt, "Scheduled block start");
  const endAt = timestamp(value.endAt, "Scheduled block end");
  assertTimeRange(startAt, endAt, "Scheduled block");
  return {
    id: text(value.id, "Scheduled block id", 120),
    taskId: text(value.taskId, "Scheduled block task id", 120),
    startAt,
    endAt,
  };
}

function parseUnscheduled(value: unknown): UnscheduledWork {
  if (!isRecord(value)) throw new Error("Unscheduled work is invalid");
  return {
    taskId: text(value.taskId, "Unscheduled task id", 120),
    remainingMinutes: integer(value.remainingMinutes, "Unscheduled minutes", 1, 1_440),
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

function parsePlan(value: unknown): Plan {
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

function parseCourse(value: unknown): CourseSection {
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

function parseCommitment(value: unknown): WeeklyCommitment {
  if (!isRecord(value) || !Array.isArray(value.meetings) || value.meetings.length > 5) {
    throw new Error("Weekly commitment is invalid");
  }
  const commitment: WeeklyCommitment = {
    id: text(value.id, "Commitment id", 120),
    title: text(value.title, "Commitment title", 120),
    meetings: value.meetings.map(parseMeeting),
    effort: oneOf(value.effort, ["light", "moderate", "high"] as const, "Commitment effort") as WeeklyEffort,
  };
  if (value.source !== undefined) {
    commitment.source = oneOf(value.source, ["sample", "student"] as const, "Commitment source");
  }
  return commitment;
}

function parseWeeklyState(value: unknown): WeeklyCoachState {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["fixedEvents", "tasks", "availability", "settings", "plan"]) ||
    !Array.isArray(value.fixedEvents) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.availability) ||
    value.availability.length > COACH_MAX_CONTEXT_ITEMS
  ) {
    throw new Error("Weekly planner state is invalid");
  }
  const state: WeeklyCoachState = {
    fixedEvents: value.fixedEvents.map(parseFixedEvent),
    tasks: value.tasks.map(parseFlexibleTask),
    availability: value.availability.map(parseAvailability),
    settings: parseSettings(value.settings),
    plan: parsePlan(value.plan),
  };
  if (state.fixedEvents.length + state.tasks.length + state.plan.blocks.length > COACH_MAX_CONTEXT_ITEMS) {
    throw new Error("Weekly planner state is too large");
  }
  assertUniqueIds([...state.fixedEvents, ...state.tasks], "Weekly planner items");
  assertUniqueIds(state.availability, "Availability windows");
  return state;
}

function parseCourseState(value: unknown): CourseCoachState {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["selectedCourses", "commitments"]) ||
    !Array.isArray(value.selectedCourses) ||
    !Array.isArray(value.commitments) ||
    value.selectedCourses.length + value.commitments.length > COACH_MAX_CONTEXT_ITEMS
  ) {
    throw new Error("Course planner state is invalid");
  }
  const state: CourseCoachState = {
    selectedCourses: value.selectedCourses.map(parseCourse),
    commitments: value.commitments.map(parseCommitment),
  };
  assertUniqueIds([...state.selectedCourses, ...state.commitments], "Course planner items");
  return state;
}

function parseSelectedTarget(value: unknown): CoachSelectedTarget | null {
  if (value === null) return null;
  if (!isRecord(value) || !hasExactKeys(value, ["kind", "id"])) {
    throw new Error("Selected target is invalid");
  }
  return {
    kind: oneOf(
      value.kind,
      ["fixed-event", "flexible-task", "scheduled-block", "weekly-commitment", "course-section"] as const,
      "Selected target kind",
    ),
    id: text(value.id, "Selected target id", 120),
  };
}

function parseRecentMessages(value: unknown) {
  if (!Array.isArray(value) || value.length > COACH_MAX_MESSAGES) {
    throw new Error("Recent messages are invalid");
  }
  const messages = value.map((message): CoachMessage => {
    if (!isRecord(message) || !hasExactKeys(message, ["role", "text"])) {
      throw new Error("Recent message is invalid");
    }
    return {
      role: oneOf(message.role, ["student", "coach"] as const, "Message role"),
      text: text(message.text, "Message text", 1_000).trim(),
    };
  });
  return trimCoachMessages(messages);
}

export function parseCoachRequest(value: unknown): CoachRequest {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ["planner", "message", "recentMessages", "selectedTarget", "state"])
  ) {
    throw new Error("Coach request is invalid");
  }
  const planner = oneOf(value.planner, ["weekly", "courses"] as const, "Planner") as CoachPlanner;
  const common = {
    message: text(value.message, "Student message", 1_000).trim(),
    recentMessages: parseRecentMessages(value.recentMessages),
    selectedTarget: parseSelectedTarget(value.selectedTarget),
  };
  if (planner === "weekly") {
    return { planner, ...common, state: parseWeeklyState(value.state) };
  }
  return { planner, ...common, state: parseCourseState(value.state) };
}
