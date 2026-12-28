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
import type { WaitingDeadline } from "./later-work.ts";
import {
  assertUniqueIds,
  isRecord,
  LONGEST_TITLE,
  oneOf,
  parseCommitment,
  parseCourse,
  parsePlan,
  parseSchedulingInput,
  parseSource,
  text,
  timestamp,
} from "./planner-items.ts";
import type { CancelledEvent } from "./week-events.ts";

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

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function parseWaitingDeadlines(value: unknown) {
  if (!Array.isArray(value) || value.length > COACH_MAX_CONTEXT_ITEMS) {
    throw new Error("Waiting deadlines are invalid");
  }
  return value.map((deadline): WaitingDeadline => {
    if (!isRecord(deadline)) throw new Error("Waiting deadline is invalid");
    const { source } = deadline;
    if (!hasExactKeys(deadline, ["id", "title", "deadlineAt", ...(source === undefined ? [] : ["source"])])) {
      throw new Error("Waiting deadline is invalid");
    }
    return {
      id: text(deadline.id, "Waiting deadline id", 120),
      title: text(deadline.title, "Waiting deadline title", LONGEST_TITLE),
      deadlineAt: timestamp(deadline.deadlineAt, "Waiting deadline"),
      ...(source !== undefined && { source: parseSource(source) }),
    };
  });
}

function parseCancelledEvents(value: unknown) {
  if (!Array.isArray(value) || value.length > COACH_MAX_CONTEXT_ITEMS) {
    throw new Error("Cancelled events are invalid");
  }
  return value.map((event): CancelledEvent => {
    if (!isRecord(event) || !hasExactKeys(event, ["id", "title", "startAt", "endAt"])) {
      throw new Error("Cancelled event is invalid");
    }
    return {
      id: text(event.id, "Cancelled event id", 120),
      title: text(event.title, "Cancelled event title", LONGEST_TITLE),
      startAt: timestamp(event.startAt, "Cancelled event start"),
      endAt: timestamp(event.endAt, "Cancelled event end"),
    };
  });
}

const WEEKLY_STATE_KEYS = ["fixedEvents", "tasks", "availability", "settings", "plan"];
/** What a page of an older version may not send. */
const LATER_STATE_KEYS = ["waitingDeadlines", "cancelled"];

function parseWeeklyState(value: unknown): WeeklyCoachState {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [...WEEKLY_STATE_KEYS, ...LATER_STATE_KEYS.filter((key) => value[key] !== undefined)])
  ) {
    throw new Error("Weekly planner state is invalid");
  }
  const state: WeeklyCoachState = {
    ...parseSchedulingInput(value),
    plan: parsePlan(value.plan),
    ...(value.waitingDeadlines !== undefined && { waitingDeadlines: parseWaitingDeadlines(value.waitingDeadlines) }),
    ...(value.cancelled !== undefined && { cancelled: parseCancelledEvents(value.cancelled) }),
  };
  const { availability, cancelled = [], fixedEvents, plan, tasks, waitingDeadlines = [] } = state;
  assertUniqueIds([...fixedEvents, ...tasks, ...waitingDeadlines, ...cancelled], "Weekly planner items");
  if (
    fixedEvents.length + tasks.length + plan.blocks.length > COACH_MAX_CONTEXT_ITEMS ||
    availability.length > COACH_MAX_CONTEXT_ITEMS
  ) {
    throw new Error("Weekly planner state is too large");
  }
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
      [
        "fixed-event",
        "flexible-task",
        "scheduled-block",
        "waiting-deadline",
        "cancelled-event",
        "weekly-commitment",
        "course-section",
      ] as const,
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
