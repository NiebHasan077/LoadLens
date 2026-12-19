import type { FixedEvent, LocationKind, Priority } from "./types.ts";
import type { WeeklyEffort, WeekdayIndex } from "./course-planner.ts";

export const COACH_MAX_MESSAGES = 20;
export const COACH_MAX_MESSAGE_CHARACTERS = 1_000;
export const COACH_MAX_FACT_CITATIONS = 20;
export const COACH_MAX_CONTEXT_ITEMS = 250;

export type CoachPlanner = "weekly" | "courses";
export type CoachMessageRole = "student" | "coach";
export type CoachMessage = {
  role: CoachMessageRole;
  text: string;
};

export type CoachItemKind =
  | "fixed-event"
  | "flexible-task"
  | "scheduled-block"
  | "weekly-commitment"
  | "course-section";

export type CoachEditableItemKind = Extract<
  CoachItemKind,
  "fixed-event" | "flexible-task" | "weekly-commitment"
>;

export type CoachOperation = "create" | "update" | "delete";

export type CoachChanges = {
  title: string | null;
  startAt: string | null;
  endAt: string | null;
  category: FixedEvent["category"] | null;
  location: LocationKind | null;
  earliestStartAt: string | null;
  deadlineAt: string | null;
  estimatedMinutes: number | null;
  priority: Priority | null;
  splittingAllowed: boolean | null;
  minimumBlockMinutes: number | null;
  preferredLocation: LocationKind | null;
  days: WeekdayIndex[] | null;
  startMinute: number | null;
  endMinute: number | null;
  effort: WeeklyEffort | null;
};

export const COACH_CHANGE_KEYS = [
  "title",
  "startAt",
  "endAt",
  "category",
  "location",
  "earliestStartAt",
  "deadlineAt",
  "estimatedMinutes",
  "priority",
  "splittingAllowed",
  "minimumBlockMinutes",
  "preferredLocation",
  "days",
  "startMinute",
  "endMinute",
  "effort",
] as const satisfies readonly (keyof CoachChanges)[];

export function emptyCoachChanges(): CoachChanges {
  return {
    title: null,
    startAt: null,
    endAt: null,
    category: null,
    location: null,
    earliestStartAt: null,
    deadlineAt: null,
    estimatedMinutes: null,
    priority: null,
    splittingAllowed: null,
    minimumBlockMinutes: null,
    preferredLocation: null,
    days: null,
    startMinute: null,
    endMinute: null,
    effort: null,
  };
}

export type CoachAnswer = {
  type: "answer";
  message: string;
  citedFactIds: string[];
};

export type CoachClarification = {
  type: "clarification";
  message: string;
};

export type CoachLimitation = {
  type: "limitation";
  message: string;
};

export type CoachProposalIntent = {
  type: "change_proposal";
  message: string;
  operation: CoachOperation;
  itemKind: CoachEditableItemKind;
  targetId: string | null;
  changes: CoachChanges;
};

export type CoachModelOutput =
  | CoachAnswer
  | CoachClarification
  | CoachLimitation
  | CoachProposalIntent;

export type CoachError = {
  type: "error";
  message: string;
  retryable: boolean;
};

export type CoachImpactMetric = {
  id: string;
  label: string;
  before: string | number;
  after: string | number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function parseMessage(value: unknown) {
  if (
    typeof value !== "string" ||
    value.trim().length === 0 ||
    value.length > COACH_MAX_MESSAGE_CHARACTERS
  ) {
    throw new Error("Coach message is invalid");
  }
  return value.trim();
}

function nullableString(value: unknown, maximum = 160): value is string | null {
  return value === null || (
    typeof value === "string" && value.trim().length > 0 && value.length <= maximum
  );
}

function nullableIso(value: unknown): value is string | null {
  return value === null || (
    typeof value === "string" && Number.isFinite(Date.parse(value))
  );
}

function parseChanges(value: unknown): CoachChanges {
  if (!isRecord(value) || !hasExactKeys(value, COACH_CHANGE_KEYS)) {
    throw new Error("Coach changes have an unexpected shape");
  }
  if (!nullableString(value.title, 120)) throw new Error("Coach title is invalid");
  if (!nullableIso(value.startAt) || !nullableIso(value.endAt)) {
    throw new Error("Coach event time is invalid");
  }
  if (!nullableIso(value.earliestStartAt) || !nullableIso(value.deadlineAt)) {
    throw new Error("Coach task window is invalid");
  }
  const categories = new Set(["class", "work", "exam", "meeting", "personal", "travel"]);
  if (value.category !== null && !categories.has(value.category as string)) {
    throw new Error("Coach event category is invalid");
  }
  const locations = new Set(["campus", "home", "off-campus", "online"]);
  if (value.location !== null && !locations.has(value.location as string)) {
    throw new Error("Coach event location is invalid");
  }
  if (value.preferredLocation !== null && !locations.has(value.preferredLocation as string)) {
    throw new Error("Coach task location is invalid");
  }
  if (
    value.estimatedMinutes !== null &&
    (!Number.isInteger(value.estimatedMinutes) || Number(value.estimatedMinutes) < 15 || Number(value.estimatedMinutes) > 1_440)
  ) {
    throw new Error("Coach task duration is invalid");
  }
  const priorities = new Set(["must", "should", "could"]);
  if (value.priority !== null && !priorities.has(value.priority as string)) {
    throw new Error("Coach priority is invalid");
  }
  if (value.splittingAllowed !== null && typeof value.splittingAllowed !== "boolean") {
    throw new Error("Coach splitting choice is invalid");
  }
  if (
    value.minimumBlockMinutes !== null &&
    (!Number.isInteger(value.minimumBlockMinutes) || Number(value.minimumBlockMinutes) < 15 || Number(value.minimumBlockMinutes) > 720)
  ) {
    throw new Error("Coach minimum block is invalid");
  }
  if (
    value.days !== null &&
    (!Array.isArray(value.days) ||
      value.days.length === 0 ||
      value.days.length > 5 ||
      !value.days.every((day) => Number.isInteger(day) && Number(day) >= 0 && Number(day) <= 4) ||
      new Set(value.days).size !== value.days.length)
  ) {
    throw new Error("Coach weekdays are invalid");
  }
  for (const key of ["startMinute", "endMinute"] as const) {
    const minute = value[key];
    if (minute !== null && (!Number.isInteger(minute) || Number(minute) < 0 || Number(minute) > 1_440)) {
      throw new Error("Coach meeting time is invalid");
    }
  }
  const efforts = new Set(["light", "moderate", "high"]);
  if (value.effort !== null && !efforts.has(value.effort as string)) {
    throw new Error("Coach effort is invalid");
  }
  return value as CoachChanges;
}

const COACH_CHANGE_KEY_SET = new Set<string>(COACH_CHANGE_KEYS);

/**
 * The live model output lists only the fields a proposal sets, as field and
 * value pairs (S2), which keeps its schema to one union-typed parameter. This
 * turns the list into the full changes object and runs each field's checks.
 */
function parseChangeList(value: unknown): CoachChanges {
  if (!Array.isArray(value) || value.length > COACH_CHANGE_KEYS.length) {
    throw new Error("Coach changes have an unexpected shape");
  }
  const changes: Record<string, unknown> = emptyCoachChanges();
  const named = new Set<string>();
  for (const entry of value as unknown[]) {
    if (!isRecord(entry) || !hasExactKeys(entry, ["field", "value"])) {
      throw new Error("Coach changes have an unexpected shape");
    }
    if (typeof entry.field !== "string" || !COACH_CHANGE_KEY_SET.has(entry.field)) {
      throw new Error("Coach change field is invalid");
    }
    if (named.has(entry.field)) throw new Error("Coach changes name a field twice");
    if (entry.value === null || entry.value === undefined) {
      throw new Error("Coach change value is missing");
    }
    named.add(entry.field);
    changes[entry.field] = entry.value;
  }
  return parseChanges(changes);
}

export function parseCoachModelOutput(value: unknown): CoachModelOutput {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new Error("Claude returned an invalid Coach response");
  }
  if (value.type === "answer") {
    if (!hasExactKeys(value, ["type", "message", "citedFactIds"])) {
      throw new Error("Coach answer has an unexpected shape");
    }
    if (
      !Array.isArray(value.citedFactIds) ||
      value.citedFactIds.length === 0 ||
      value.citedFactIds.length > COACH_MAX_FACT_CITATIONS ||
      !value.citedFactIds.every((id) => typeof id === "string" && /^[a-z0-9.-]{1,120}$/i.test(id))
    ) {
      throw new Error("Coach fact citations are invalid");
    }
    return {
      type: "answer",
      message: parseMessage(value.message),
      citedFactIds: [...new Set(value.citedFactIds)],
    };
  }
  if (value.type === "clarification" || value.type === "limitation") {
    if (!hasExactKeys(value, ["type", "message"])) {
      throw new Error("Coach response has an unexpected shape");
    }
    return { type: value.type, message: parseMessage(value.message) };
  }
  if (value.type !== "change_proposal") {
    throw new Error("Claude returned an unsupported Coach response");
  }
  if (!hasExactKeys(value, ["type", "message", "operation", "itemKind", "targetId", "changes"])) {
    throw new Error("Coach proposal has an unexpected shape");
  }
  const operations = new Set<CoachOperation>(["create", "update", "delete"]);
  const itemKinds = new Set<CoachEditableItemKind>(["fixed-event", "flexible-task", "weekly-commitment"]);
  if (!operations.has(value.operation as CoachOperation)) throw new Error("Coach operation is invalid");
  if (!itemKinds.has(value.itemKind as CoachEditableItemKind)) throw new Error("Coach item kind is invalid");
  if (
    value.targetId !== null &&
    (typeof value.targetId !== "string" || value.targetId.length === 0 || value.targetId.length > 120)
  ) {
    throw new Error("Coach target is invalid");
  }
  if (value.operation === "create" && value.targetId !== null) {
    throw new Error("Coach create intent cannot target an existing item");
  }
  if (value.operation !== "create" && typeof value.targetId !== "string") {
    throw new Error("Coach update or delete intent needs one target");
  }
  const changes = parseChanges(value.changes);
  const changedValues = Object.values(changes).filter((candidate) => candidate !== null);
  if (value.operation === "update" && changedValues.length === 0) {
    throw new Error("Coach update intent contains no changes");
  }
  if (value.operation === "delete" && changedValues.length > 0) {
    throw new Error("Coach delete intent cannot contain changes");
  }
  return {
    type: "change_proposal",
    message: parseMessage(value.message),
    operation: value.operation as CoachOperation,
    itemKind: value.itemKind as CoachEditableItemKind,
    targetId: value.targetId as string | null,
    changes,
  };
}

const COACH_WIRE_KEYS = [
  "type",
  "message",
  "citedFactIds",
  "operation",
  "itemKind",
  "targetId",
  "changes",
] as const;

export function parseCoachStructuredModelOutput(value: unknown): CoachModelOutput {
  if (!isRecord(value) || !hasExactKeys(value, COACH_WIRE_KEYS)) {
    // Keep the strict branch parser available for deterministic fixtures and
    // backwards-compatible server tests. Live structured output is constrained
    // by COACH_MODEL_OUTPUT_SCHEMA to use the unified envelope below.
    return parseCoachModelOutput(value);
  }
  const responseTypes = new Set(["answer", "clarification", "change_proposal", "limitation"]);
  if (!responseTypes.has(value.type as string)) {
    throw new Error("Coach structured response type is invalid");
  }
  if (
    !Array.isArray(value.citedFactIds) ||
    value.citedFactIds.length > COACH_MAX_FACT_CITATIONS ||
    !value.citedFactIds.every((id) => typeof id === "string" && /^[a-z0-9.-]{1,120}$/i.test(id))
  ) {
    throw new Error("Coach structured fact citations are invalid");
  }
  if (typeof value.targetId !== "string" || value.targetId.length === 0 || value.targetId.length > 120) {
    throw new Error("Coach structured target is invalid");
  }
  const normalizedTargetId = value.targetId === "none" ? null : value.targetId;
  const changes = parseChangeList(value.changes);
  const changedValues = Object.values(changes).filter((candidate) => candidate !== null);
  if (value.type === "answer") {
    if (value.citedFactIds.length === 0) {
      throw new Error("Coach answer requires at least one fact citation");
    }
    if (
      value.operation !== "none" || value.itemKind !== "none" ||
      normalizedTargetId !== null || changedValues.length > 0
    ) {
      throw new Error("Coach answer contains mutation fields");
    }
    return parseCoachModelOutput({
      type: "answer",
      message: value.message,
      citedFactIds: value.citedFactIds,
    });
  }
  if (value.type === "clarification" || value.type === "limitation") {
    if (
      value.citedFactIds.length > 0 || value.operation !== "none" ||
      value.itemKind !== "none" || normalizedTargetId !== null || changedValues.length > 0
    ) {
      throw new Error("Coach non-action response contains proposal fields");
    }
    return parseCoachModelOutput({ type: value.type, message: value.message });
  }
  if (value.citedFactIds.length > 0 || value.operation === "none" || value.itemKind === "none") {
    throw new Error("Coach proposal envelope is inconsistent");
  }
  return parseCoachModelOutput({
    type: "change_proposal",
    message: value.message,
    operation: value.operation,
    itemKind: value.itemKind,
    targetId: normalizedTargetId,
    changes,
  });
}

export function trimCoachMessages(messages: readonly CoachMessage[]) {
  const normalized = messages.map((message) => {
    if (message.role !== "student" && message.role !== "coach") {
      throw new Error("Coach message role is invalid");
    }
    return { role: message.role, text: parseMessage(message.text) };
  });
  return normalized.slice(-COACH_MAX_MESSAGES);
}

export const COACH_MODEL_OUTPUT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    type: {
      type: "string",
      enum: ["answer", "clarification", "change_proposal", "limitation"],
    },
    message: { type: "string" },
    citedFactIds: {
      type: "array",
      items: { type: "string" },
    },
    operation: { type: "string", enum: ["none", "create", "update", "delete"] },
    itemKind: {
      type: "string",
      enum: ["none", "fixed-event", "flexible-task", "weekly-commitment"],
    },
    targetId: { type: "string" },
    changes: {
      type: "array",
      description:
        "Only the fields a create or update proposal sets, each once. Empty for every other response.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          field: { type: "string", enum: [...COACH_CHANGE_KEYS] },
          value: {
            description: "The new value, of the type that field takes.",
            anyOf: [
              { type: "string" },
              { type: "integer" },
              { type: "boolean" },
              { type: "array", items: { type: "integer" } },
            ],
          },
        },
        required: ["field", "value"],
      },
    },
  },
  required: [...COACH_WIRE_KEYS],
} as const;
