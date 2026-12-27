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
import { modelTime } from "./planner-items.ts";
import { DEADLINE_IN_WORDS, deadlineOf } from "./task-deadline.ts";
import type { LocationKind, PlanningSettings, Priority } from "./types.ts";

const PRIORITIES = ["must", "should", "could"] as const satisfies readonly Priority[];
const LOCATIONS = [
  "campus",
  "home",
  "off-campus",
  "online",
] as const satisfies readonly LocationKind[];

// The task draft contract, defined once: TASK_DRAFT_SCHEMA is the output
// format the providers receive, and parseTaskDraftOutput checks the answer
// against it before the range checks. ClaudeTaskDraft is what the page gets.
const TASK_DRAFT_VALUES = object({
  title: nullable(string(), "Concise task title supported by the student's words, otherwise null."),
  earliestStartAt: nullable(
    string(),
    "Explicit earliest start as ISO 8601 with timezone offset, otherwise null.",
  ),
  deadline: nullable(
    DEADLINE_IN_WORDS,
    "When the work has to be done, as soon as the student names the day, otherwise null.",
  ),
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

type TaskDraftAnswer = Infer<typeof TASK_DRAFT_VALUES>;

export type ClaudeTaskDraft = Omit<TaskDraftAnswer, "deadline"> & { deadlineAt: string | null };

const TASK_DRAFT_CONTRACT = object({
  draft: TASK_DRAFT_VALUES,
  explicitFields: arrayOf(
    oneOf(TASK_DRAFT_FIELDS),
    "Only fields directly supported by the student text.",
  ),
});

export const TASK_DRAFT_SCHEMA = TASK_DRAFT_CONTRACT.schema;

// The planning context a task draft request carries, checked by the route.
export type TaskDraftContext = Pick<PlanningSettings, "horizonEndAt" | "horizonStartAt" | "timezone">;

export type ParsedTaskDraft = {
  draft: ClaudeTaskDraft;
  explicitFields: TaskDraftField[];
  missingFields: Array<keyof ClaudeTaskDraft>;
  /** The hour that LoadLens chose for the deadline, in words, when the student named none. */
  chosenHour: string | null;
};

function nullableString(value: string | null, maximum: number) {
  return value === null || (value.trim().length > 0 && value.length <= maximum);
}

function nullableInteger(value: number | null, minimum: number, maximum: number) {
  return value === null || (value >= minimum && value <= maximum);
}

export function parseTaskDraftOutput(
  value: unknown,
  context: TaskDraftContext,
): ParsedTaskDraft {
  const output = TASK_DRAFT_CONTRACT.check(value);
  const { deadline, earliestStartAt } = output.draft;
  const raw = {
    ...output.draft,
    earliestStartAt: earliestStartAt === null ? null : modelTime(earliestStartAt, context.timezone, "Earliest start"),
    deadline: deadline === null ? null : deadlineOf(deadline, context.timezone),
  };
  if (!nullableString(raw.title, 120)) throw new Error("Invalid task title");
  if (!nullableInteger(raw.estimatedMinutes, 1, 1440)) {
    throw new Error("Invalid task duration");
  }
  if (!nullableInteger(raw.minimumBlockMinutes, 1, 720)) {
    throw new Error("Invalid minimum block");
  }

  const explicitFields = [...new Set(output.explicitFields)];
  const explicit = new Set(explicitFields);
  const { deadline: named, ...stated } = Object.fromEntries(
    TASK_DRAFT_FIELDS.map((field) => [field, explicit.has(field) ? raw[field] : null]),
  ) as { [Field in TaskDraftField]: (typeof raw)[Field] | null };

  if (stated.splittingAllowed === false) stated.minimumBlockMinutes = null;
  // "From today" or "from Monday" may be over. Work can only begin from now on.
  if (
    stated.earliestStartAt &&
    Date.parse(stated.earliestStartAt) < Date.parse(context.horizonStartAt)
  ) {
    stated.earliestStartAt = context.horizonStartAt;
  }
  // The task has to be able to start in the week. It may be due after it.
  if (
    stated.earliestStartAt &&
    Date.parse(stated.earliestStartAt) >= Date.parse(context.horizonEndAt)
  ) {
    throw new Error("Earliest start is outside the planning horizon");
  }
  // The hour that LoadLens would choose may leave no time for the work. Then the form asks for one.
  const from = Date.parse(stated.earliestStartAt ?? context.horizonStartAt);
  const isUsable = named !== null && (named.chosenHour === null || Date.parse(named.deadlineAt) > from);
  const { chosenHour, deadlineAt } = isUsable ? named : { chosenHour: null, deadlineAt: null };
  const draft: ClaudeTaskDraft = { ...stated, deadlineAt };
  if (
    draft.deadlineAt &&
    Date.parse(draft.deadlineAt) <= Date.parse(context.horizonStartAt)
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

  const required: Array<keyof ClaudeTaskDraft> = [
    "title",
    "deadlineAt",
    "estimatedMinutes",
    "priority",
    "splittingAllowed",
  ];
  if (draft.splittingAllowed === true) required.push("minimumBlockMinutes");
  const missingFields = required.filter((field) => draft[field] === null);

  return { draft, explicitFields, missingFields, chosenHour };
}
