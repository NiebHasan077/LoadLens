import {
  anyOf,
  arrayOf,
  boolean,
  ContractError,
  integer,
  object,
  oneOf,
  string,
  type Contract,
  type Infer,
} from "./contract.ts";
import { modelTime } from "./planner-items.ts";
import type { FixedEvent, LocationKind, Priority } from "./types.ts";
import type { WeeklyEffort, WeekdayIndex } from "./course-planner.ts";

export const COACH_MAX_MESSAGES = 20;
export const COACH_MAX_MESSAGE_CHARACTERS = 1_000;
export const COACH_MAX_FACT_CITATIONS = 20;
export const COACH_MAX_ITEM_CITATIONS = 40;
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
  | "waiting-deadline"
  | "weekly-commitment"
  | "course-section";

export type CoachEditableItemKind = Extract<
  CoachItemKind,
  "fixed-event" | "flexible-task" | "weekly-commitment"
>;

export type CoachOperation = "create" | "update" | "delete";

const CATEGORIES = [
  "class",
  "work",
  "exam",
  "meeting",
  "personal",
  "travel",
] as const satisfies readonly FixedEvent["category"][];
const LOCATIONS = ["campus", "home", "off-campus", "online"] as const satisfies readonly LocationKind[];
const PRIORITIES = ["must", "should", "could"] as const satisfies readonly Priority[];
const EFFORTS = ["light", "moderate", "high"] as const satisfies readonly WeeklyEffort[];

const WEEKDAY: Contract<WeekdayIndex> = {
  schema: { type: "integer" },
  check(value, path = "") {
    const day = integer().check(value, path);
    if (day < 0 || day > 4) throw new ContractError(path, "must be a weekday from 0 to 4");
    return day as WeekdayIndex;
  },
};

// What each change field holds when a proposal sets it, defined once: the
// field names in the output format, the CoachChanges type and each value's
// check all come from here.
const COACH_CHANGE_VALUES = object({
  title: string(),
  startAt: string(),
  endAt: string(),
  category: oneOf(CATEGORIES),
  location: oneOf(LOCATIONS),
  earliestStartAt: string(),
  deadlineAt: string(),
  estimatedMinutes: integer(),
  priority: oneOf(PRIORITIES),
  splittingAllowed: boolean(),
  minimumBlockMinutes: integer(),
  preferredLocation: oneOf(LOCATIONS),
  days: arrayOf(WEEKDAY),
  startMinute: integer(),
  endMinute: integer(),
  effort: oneOf(EFFORTS),
});

type CoachChangeValues = Infer<typeof COACH_CHANGE_VALUES>;

export type CoachChangeKey = keyof CoachChangeValues;

export type CoachChanges = { [K in CoachChangeKey]: CoachChangeValues[K] | null };

export const COACH_CHANGE_KEYS = COACH_CHANGE_VALUES.keys;

export function emptyCoachChanges(): CoachChanges {
  return Object.fromEntries(COACH_CHANGE_KEYS.map((key) => [key, null])) as CoachChanges;
}

export type CoachAnswer = {
  type: "answer";
  message: string;
  citedFactIds: string[];
  /** The items of the planner that the answer is about. LoadLens shows when each takes place. */
  citedItemIds: string[];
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

const COACH_RESPONSE_TYPES = ["answer", "clarification", "change_proposal", "limitation"] as const;
const COACH_OPERATIONS = ["create", "update", "delete"] as const satisfies readonly CoachOperation[];
const COACH_EDITABLE_ITEM_KINDS = [
  "fixed-event",
  "flexible-task",
  "weekly-commitment",
] as const satisfies readonly CoachEditableItemKind[];

// The Coach output contract, defined once. The model always answers with
// every key; "none" and empty lists fill the keys a response type does not
// use, and changes lists only the fields a proposal sets (S2), which keeps
// the format to one union-typed parameter.
const COACH_ENVELOPE = object({
  type: oneOf(COACH_RESPONSE_TYPES),
  message: string(),
  citedFactIds: arrayOf(string()),
  citedItemIds: arrayOf(string()),
  operation: oneOf(["none", ...COACH_OPERATIONS]),
  itemKind: oneOf(["none", ...COACH_EDITABLE_ITEM_KINDS]),
  targetId: string(),
  changes: arrayOf(
    object({
      field: oneOf(COACH_CHANGE_KEYS),
      value: anyOf(
        [string(), integer(), boolean(), arrayOf(integer())],
        "The new value, of the type that field takes.",
      ),
    }),
    "Only the fields a create or update proposal sets, each once. Empty for every other response.",
  ),
});

export type CoachEnvelope = Infer<typeof COACH_ENVELOPE>;

export const COACH_MODEL_OUTPUT_SCHEMA = COACH_ENVELOPE.schema;

const CHANGE_PROBLEMS: { [K in CoachChangeKey]: string } = {
  title: "Coach title is invalid",
  startAt: "Coach event time is invalid",
  endAt: "Coach event time is invalid",
  category: "Coach event category is invalid",
  location: "Coach event location is invalid",
  earliestStartAt: "Coach task window is invalid",
  deadlineAt: "Coach task window is invalid",
  estimatedMinutes: "Coach task duration is invalid",
  priority: "Coach priority is invalid",
  splittingAllowed: "Coach splitting choice is invalid",
  minimumBlockMinutes: "Coach minimum block is invalid",
  preferredLocation: "Coach task location is invalid",
  days: "Coach weekdays are invalid",
  startMinute: "Coach meeting time is invalid",
  endMinute: "Coach meeting time is invalid",
  effort: "Coach effort is invalid",
};

const FACT_ID = /^[a-z0-9.-]{1,120}$/i;

// Also checks the messages of a Coach request, which arrive unchecked.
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

function setChange<K extends CoachChangeKey>(changes: CoachChanges, field: K, value: unknown) {
  try {
    changes[field] = COACH_CHANGE_VALUES.fields[field].check(value) as CoachChanges[K];
  } catch (error) {
    if (error instanceof ContractError) throw new Error(CHANGE_PROBLEMS[field]);
    throw error;
  }
}

// The checks the output format cannot express: lengths, times and ranges.
function checkChangeRanges(changes: CoachChanges, timeZone: string) {
  const problem = (field: CoachChangeKey) => new Error(CHANGE_PROBLEMS[field]);
  if (changes.title !== null && (changes.title.trim().length === 0 || changes.title.length > 120)) {
    throw problem("title");
  }
  for (const field of ["startAt", "endAt", "earliestStartAt", "deadlineAt"] as const) {
    const value = changes[field];
    if (value === null) continue;
    try {
      changes[field] = modelTime(value, timeZone, field);
    } catch {
      throw problem(field);
    }
  }
  const minutes = changes.estimatedMinutes;
  if (minutes !== null && (minutes < 15 || minutes > 1_440)) throw problem("estimatedMinutes");
  const block = changes.minimumBlockMinutes;
  if (block !== null && (block < 15 || block > 720)) throw problem("minimumBlockMinutes");
  const days = changes.days;
  if (days !== null && (days.length === 0 || days.length > 5 || new Set(days).size !== days.length)) {
    throw problem("days");
  }
  for (const field of ["startMinute", "endMinute"] as const) {
    const minute = changes[field];
    if (minute !== null && (minute < 0 || minute > 1_440)) throw problem(field);
  }
}

function changesFromList(entries: CoachEnvelope["changes"], timeZone: string): CoachChanges {
  const changes = emptyCoachChanges();
  const named = new Set<CoachChangeKey>();
  for (const entry of entries) {
    if (named.has(entry.field)) throw new Error("Coach changes name a field twice");
    named.add(entry.field);
    setChange(changes, entry.field, entry.value);
  }
  checkChangeRanges(changes, timeZone);
  return changes;
}

function checkEnvelope(value: unknown): CoachEnvelope {
  try {
    return COACH_ENVELOPE.check(value);
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    // The path names the problem; the message never carries a value.
    throw new Error(`Coach response has an unexpected shape: ${error.message}`);
  }
}

/**
 * Checks the model's envelope and turns it into one strict response branch,
 * with its times as instants. `timeZone` is the student's.
 */
export function parseCoachStructuredModelOutput(value: unknown, timeZone: string): CoachModelOutput {
  const envelope = checkEnvelope(value);
  const message = parseMessage(envelope.message);
  const { citedFactIds, citedItemIds } = envelope;
  if (citedFactIds.length > COACH_MAX_FACT_CITATIONS || !citedFactIds.every((id) => FACT_ID.test(id))) {
    throw new Error("Coach fact citations are invalid");
  }
  if (citedItemIds.length > COACH_MAX_ITEM_CITATIONS) {
    throw new Error("Coach item citations are invalid");
  }
  const cites = citedFactIds.length + citedItemIds.length > 0;
  if (envelope.targetId.length === 0 || envelope.targetId.length > 120) {
    throw new Error("Coach target is invalid");
  }
  const targetId = envelope.targetId === "none" ? null : envelope.targetId;
  const changes = changesFromList(envelope.changes, timeZone);
  const changed = envelope.changes.length > 0;
  const { type, operation, itemKind } = envelope;

  if (type === "answer") {
    if (!cites) {
      throw new Error("Coach answer requires at least one citation");
    }
    if (operation !== "none" || itemKind !== "none" || targetId !== null || changed) {
      throw new Error("Coach answer contains mutation fields");
    }
    return {
      type,
      message,
      citedFactIds: [...new Set(citedFactIds)],
      citedItemIds: [...new Set(citedItemIds)],
    };
  }
  if (type === "clarification" || type === "limitation") {
    if (cites || operation !== "none" || itemKind !== "none" || targetId !== null || changed) {
      throw new Error("Coach non-action response contains proposal fields");
    }
    return { type, message };
  }
  if (cites || operation === "none" || itemKind === "none") {
    throw new Error("Coach proposal envelope is inconsistent");
  }
  if (operation === "create" && targetId !== null) {
    throw new Error("Coach create intent cannot target an existing item");
  }
  if (operation !== "create" && targetId === null) {
    throw new Error("Coach update or delete intent needs one target");
  }
  if (operation === "update" && !changed) {
    throw new Error("Coach update intent contains no changes");
  }
  if (operation === "delete" && changed) {
    throw new Error("Coach delete intent cannot contain changes");
  }
  return { type, message, operation, itemKind, targetId, changes };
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
