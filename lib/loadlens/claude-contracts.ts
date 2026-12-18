import type { LocationKind, Priority } from "./types.ts";

export const TASK_DRAFT_FIELDS = [
  "title",
  "earliestStartAt",
  "deadlineAt",
  "estimatedMinutes",
  "priority",
  "splittingAllowed",
  "minimumBlockMinutes",
  "preferredLocation",
] as const;

export type TaskDraftField = (typeof TASK_DRAFT_FIELDS)[number];

export type ClaudeTaskDraft = {
  title: string | null;
  earliestStartAt: string | null;
  deadlineAt: string | null;
  estimatedMinutes: number | null;
  priority: Priority | null;
  splittingAllowed: boolean | null;
  minimumBlockMinutes: number | null;
  preferredLocation: LocationKind | null;
};

export type TaskDraftContext = {
  timezone: string;
  horizonStartAt: string;
  horizonEndAt: string;
};

export type ParsedTaskDraft = {
  draft: ClaudeTaskDraft;
  explicitFields: TaskDraftField[];
  missingFields: TaskDraftField[];
};

export const TASK_DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    draft: {
      type: "object",
      additionalProperties: false,
      properties: {
        title: {
          type: ["string", "null"],
          description: "Concise task title supported by the student's words, otherwise null.",
        },
        earliestStartAt: {
          type: ["string", "null"],
          description: "Explicit earliest start as ISO 8601 with timezone offset, otherwise null.",
        },
        deadlineAt: {
          type: ["string", "null"],
          description: "Explicit deadline as ISO 8601 with timezone offset, otherwise null.",
        },
        estimatedMinutes: {
          type: ["integer", "null"],
          description: "Explicit student-provided effort converted to minutes, otherwise null.",
        },
        priority: {
          anyOf: [
            { type: "string", enum: ["must", "should", "could"] },
            { type: "null" },
          ],
        },
        splittingAllowed: {
          type: ["boolean", "null"],
          description: "Whether the student explicitly allowed or disallowed splitting, otherwise null.",
        },
        minimumBlockMinutes: {
          type: ["integer", "null"],
          description: "Explicit smallest work block converted to minutes, otherwise null.",
        },
        preferredLocation: {
          anyOf: [
            {
              type: "string",
              enum: ["campus", "home", "off-campus", "online"],
            },
            { type: "null" },
          ],
        },
      },
      required: [...TASK_DRAFT_FIELDS],
    },
    explicitFields: {
      type: "array",
      items: { type: "string", enum: [...TASK_DRAFT_FIELDS] },
      description: "Only fields directly supported by the student text.",
    },
  },
  required: ["draft", "explicitFields"],
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return (
    actual.length === expected.length &&
    actual.every((key, index) => key === expected[index])
  );
}

function nullableString(value: unknown, maximum: number) {
  return (
    value === null ||
    (typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= maximum)
  );
}

function nullableInteger(value: unknown, minimum: number, maximum: number) {
  return (
    value === null ||
    (Number.isInteger(value) && Number(value) >= minimum && Number(value) <= maximum)
  );
}

function nullableIsoDate(value: unknown) {
  return (
    value === null ||
    (typeof value === "string" && Number.isFinite(Date.parse(value)))
  );
}

export function parseTaskDraftOutput(
  value: unknown,
  context: TaskDraftContext,
): ParsedTaskDraft {
  if (!isRecord(value) || !hasExactKeys(value, ["draft", "explicitFields"])) {
    throw new Error("Claude returned an unexpected task draft shape");
  }
  if (!isRecord(value.draft) || !hasExactKeys(value.draft, TASK_DRAFT_FIELDS)) {
    throw new Error("Claude returned an unexpected task field shape");
  }
  if (
    !Array.isArray(value.explicitFields) ||
    !value.explicitFields.every(
      (field): field is TaskDraftField =>
        typeof field === "string" &&
        TASK_DRAFT_FIELDS.includes(field as TaskDraftField),
    )
  ) {
    throw new Error("Claude returned invalid explicit field metadata");
  }

  const raw = value.draft;
  if (!nullableString(raw.title, 120)) throw new Error("Invalid task title");
  if (!nullableIsoDate(raw.earliestStartAt)) throw new Error("Invalid earliest start");
  if (!nullableIsoDate(raw.deadlineAt)) throw new Error("Invalid deadline");
  if (!nullableInteger(raw.estimatedMinutes, 1, 1440)) {
    throw new Error("Invalid task duration");
  }
  if (
    raw.priority !== null &&
    raw.priority !== "must" &&
    raw.priority !== "should" &&
    raw.priority !== "could"
  ) {
    throw new Error("Invalid task priority");
  }
  if (raw.splittingAllowed !== null && typeof raw.splittingAllowed !== "boolean") {
    throw new Error("Invalid splitting choice");
  }
  if (!nullableInteger(raw.minimumBlockMinutes, 1, 720)) {
    throw new Error("Invalid minimum block");
  }
  if (
    raw.preferredLocation !== null &&
    raw.preferredLocation !== "campus" &&
    raw.preferredLocation !== "home" &&
    raw.preferredLocation !== "off-campus" &&
    raw.preferredLocation !== "online"
  ) {
    throw new Error("Invalid preferred location");
  }

  const explicitFields = [...new Set(value.explicitFields)];
  const explicit = new Set(explicitFields);
  const draft = Object.fromEntries(
    TASK_DRAFT_FIELDS.map((field) => [field, explicit.has(field) ? raw[field] : null]),
  ) as ClaudeTaskDraft;

  if (draft.splittingAllowed === false) draft.minimumBlockMinutes = null;
  if (
    draft.earliestStartAt &&
    (Date.parse(draft.earliestStartAt) < Date.parse(context.horizonStartAt) ||
      Date.parse(draft.earliestStartAt) > Date.parse(context.horizonEndAt))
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
