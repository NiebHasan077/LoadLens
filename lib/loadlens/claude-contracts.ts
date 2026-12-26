import {
  arrayOf,
  boolean,
  integer,
  nullable,
  object,
  oneOf,
  string,
  type Infer,
} from "./contract.ts";
import type { LocationKind, Priority } from "./types.ts";

const PRIORITIES = ["must", "should", "could"] as const satisfies readonly Priority[];
const LOCATIONS = [
  "campus",
  "home",
  "off-campus",
  "online",
] as const satisfies readonly LocationKind[];

// The task draft contract, defined once: TASK_DRAFT_SCHEMA is the output
// format the providers receive, ClaudeTaskDraft is its type, and
// parseTaskDraftOutput checks the answer against it before the range checks.
const TASK_DRAFT_VALUES = object({
  title: nullable(string(), "Concise task title supported by the student's words, otherwise null."),
  earliestStartAt: nullable(
    string(),
    "Explicit earliest start as ISO 8601 with timezone offset, otherwise null.",
  ),
  deadlineAt: nullable(string(), "Explicit deadline as ISO 8601 with timezone offset, otherwise null."),
  estimatedMinutes: nullable(
    integer(),
    "Explicit student-provided effort converted to minutes, otherwise null.",
  ),
  priority: nullable(oneOf(PRIORITIES)),
  splittingAllowed: nullable(
    boolean(),
    "Whether the student explicitly allowed or disallowed splitting, otherwise null.",
  ),
  minimumBlockMinutes: nullable(
    integer(),
    "Explicit smallest work block converted to minutes, otherwise null.",
  ),
  preferredLocation: nullable(oneOf(LOCATIONS)),
});

export const TASK_DRAFT_FIELDS = TASK_DRAFT_VALUES.keys;

export type TaskDraftField = (typeof TASK_DRAFT_FIELDS)[number];

export type ClaudeTaskDraft = Infer<typeof TASK_DRAFT_VALUES>;

const TASK_DRAFT_CONTRACT = object({
  draft: TASK_DRAFT_VALUES,
  explicitFields: arrayOf(
    oneOf(TASK_DRAFT_FIELDS),
    "Only fields directly supported by the student text.",
  ),
});

export const TASK_DRAFT_SCHEMA = TASK_DRAFT_CONTRACT.schema;

// The planning context a task draft request carries, checked by the route.
const TASK_DRAFT_CONTEXT = object({
  timezone: string(),
  horizonStartAt: string(),
  horizonEndAt: string(),
});

export type TaskDraftContext = Infer<typeof TASK_DRAFT_CONTEXT>;

export type ParsedTaskDraft = {
  draft: ClaudeTaskDraft;
  explicitFields: TaskDraftField[];
  missingFields: TaskDraftField[];
};

export function parseTaskDraftContext(value: unknown): TaskDraftContext {
  const context = TASK_DRAFT_CONTEXT.check(value);
  const start = Date.parse(context.horizonStartAt);
  const end = Date.parse(context.horizonEndAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new Error("Planning horizon is invalid");
  }
  return { ...context, timezone: context.timezone.slice(0, 80) };
}

function nullableString(value: string | null, maximum: number) {
  return value === null || (value.trim().length > 0 && value.length <= maximum);
}

function nullableInteger(value: number | null, minimum: number, maximum: number) {
  return value === null || (value >= minimum && value <= maximum);
}

function nullableIsoDate(value: string | null) {
  return value === null || Number.isFinite(Date.parse(value));
}

export function parseTaskDraftOutput(
  value: unknown,
  context: TaskDraftContext,
): ParsedTaskDraft {
  const output = TASK_DRAFT_CONTRACT.check(value);
  const raw = output.draft;
  if (!nullableString(raw.title, 120)) throw new Error("Invalid task title");
  if (!nullableIsoDate(raw.earliestStartAt)) throw new Error("Invalid earliest start");
  if (!nullableIsoDate(raw.deadlineAt)) throw new Error("Invalid deadline");
  if (!nullableInteger(raw.estimatedMinutes, 1, 1440)) {
    throw new Error("Invalid task duration");
  }
  if (!nullableInteger(raw.minimumBlockMinutes, 1, 720)) {
    throw new Error("Invalid minimum block");
  }

  const explicitFields = [...new Set(output.explicitFields)];
  const explicit = new Set(explicitFields);
  const draft = Object.fromEntries(
    TASK_DRAFT_FIELDS.map((field) => [field, explicit.has(field) ? raw[field] : null]),
  ) as ClaudeTaskDraft;

  if (draft.splittingAllowed === false) draft.minimumBlockMinutes = null;
  // "From today" or "from Monday" may be over. Work can only begin from now on.
  if (
    draft.earliestStartAt &&
    Date.parse(draft.earliestStartAt) < Date.parse(context.horizonStartAt)
  ) {
    draft.earliestStartAt = context.horizonStartAt;
  }
  if (
    draft.earliestStartAt &&
    Date.parse(draft.earliestStartAt) > Date.parse(context.horizonEndAt)
  ) {
    throw new Error("Earliest start is outside the planning horizon");
  }
  if (
    draft.deadlineAt &&
    (Date.parse(draft.deadlineAt) < Date.parse(context.horizonStartAt) ||
      Date.parse(draft.deadlineAt) > Date.parse(context.horizonEndAt))
  ) {
    throw new Error("Deadline is outside the planning horizon");
  }
  if (
    draft.earliestStartAt &&
    draft.deadlineAt &&
    Date.parse(draft.earliestStartAt) >= Date.parse(draft.deadlineAt)
  ) {
    throw new Error("Task scheduling window is invalid");
  }

  const required: TaskDraftField[] = [
    "title",
    "deadlineAt",
    "estimatedMinutes",
    "priority",
    "splittingAllowed",
  ];
  if (draft.splittingAllowed === true) required.push("minimumBlockMinutes");
  const missingFields = required.filter((field) => draft[field] === null);

  return { draft, explicitFields, missingFields };
}
