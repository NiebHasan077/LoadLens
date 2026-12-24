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
import {
  assertUniqueIds,
  isRecord,
  oneOf,
  parseAvailability,
  parseCommitment,
  parseCourse,
  parseFixedEvent,
  parseFlexibleTask,
  parsePlan,
  parseSettings,
  text,
} from "./planner-items.ts";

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
