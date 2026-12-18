import type {
  FeasibilityState,
  LocationKind,
  Plan,
  PlanIssueCode,
  Priority,
  UnscheduledReason,
} from "./types.ts";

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

export type ExplanationFacts = {
  feasibility: FeasibilityState;
  capacityReservePercent: number;
  metrics: {
    scheduledMinutes: number;
    unscheduledMustMinutes: number;
    unscheduledShouldMinutes: number;
    unscheduledCouldMinutes: number;
    reserveConsumedMinutes: number;
    softPreferenceViolations: number;
  };
  issueCodes: PlanIssueCode[];
  unscheduled: Array<{
    priority: Priority;
    remainingMinutes: number;
    reason: UnscheduledReason;
  }>;
};

export type ClaudePlanExplanation = {
  verdict: "balanced" | "review-needed" | "not-feasible";
  headline: string;
  summary: string;
  whyThisPlan: string[];
  tradeoffs: string[];
  nextStep: string;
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

export const PLAN_EXPLANATION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    verdict: {
      type: "string",
      enum: ["balanced", "review-needed", "not-feasible"],
      description: "Must match the deterministic feasibility state supplied in the input.",
    },
    headline: { type: "string" },
    summary: { type: "string" },
    whyThisPlan: {
      type: "array",
      items: { type: "string" },
      description: "Return one to three concise reasons grounded only in supplied facts.",
    },
    tradeoffs: {
      type: "array",
      items: { type: "string" },
      description: "Return no more than three concise tradeoffs.",
    },
    nextStep: { type: "string" },
  },
  required: ["verdict", "headline", "summary", "whyThisPlan", "tradeoffs", "nextStep"],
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

function boundedText(
  value: unknown,
  minimum: number,
  maximum: number,
): value is string {
  return (
    typeof value === "string" &&
    value.trim().length >= minimum &&
    value.length <= maximum &&
    !/\d/.test(value)
  );
}

export function parseExplanationOutput(
  value: unknown,
  expectedFeasibility?: FeasibilityState,
): ClaudePlanExplanation {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "verdict",
      "headline",
      "summary",
      "whyThisPlan",
      "tradeoffs",
      "nextStep",
    ])
  ) {
    throw new Error("Claude returned an unexpected explanation shape");
  }
  const verdicts = ["balanced", "review-needed", "not-feasible"] as const;
  if (!verdicts.includes(value.verdict as (typeof verdicts)[number])) {
    throw new Error("Invalid verdict");
  }
  if (expectedFeasibility) {
    const expectedVerdict = {
      feasible: "balanced",
      "at-risk": "review-needed",
      infeasible: "not-feasible",
    }[expectedFeasibility];
    if (value.verdict !== expectedVerdict) {
      throw new Error("Verdict contradicts deterministic feasibility");
    }
  }
  if (!boundedText(value.headline, 3, 80)) throw new Error("Invalid headline");
  if (!boundedText(value.summary, 12, 360)) throw new Error("Invalid summary");
  if (!boundedText(value.nextStep, 8, 240)) throw new Error("Invalid next step");
  if (
    !Array.isArray(value.whyThisPlan) ||
    value.whyThisPlan.length < 1 ||
    value.whyThisPlan.length > 3 ||
    !value.whyThisPlan.every((item) => boundedText(item, 6, 180))
  ) {
    throw new Error("Invalid plan reasons");
  }
  if (
    !Array.isArray(value.tradeoffs) ||
    value.tradeoffs.length > 3 ||
    !value.tradeoffs.every((item) => boundedText(item, 6, 180))
  ) {
    throw new Error("Invalid tradeoffs");
  }
  return {
    verdict: value.verdict as ClaudePlanExplanation["verdict"],
    headline: value.headline.trim(),
    summary: value.summary.trim(),
    whyThisPlan: value.whyThisPlan.map((item) => item.trim()),
    tradeoffs: value.tradeoffs.map((item) => item.trim()),
    nextStep: value.nextStep.trim(),
  };
}

export function explanationFactsFromPlan(
  plan: Plan,
  taskPriorities: ReadonlyMap<string, Priority>,
  capacityReservePercent: number,
): ExplanationFacts {
  const reserveConsumedMinutes =
    plan.issues.find((issue) => issue.code === "capacity-reserve-consumed")
      ?.minutes ?? 0;
  return {
    feasibility: plan.feasibility,
    capacityReservePercent,
    metrics: {
      scheduledMinutes: plan.metrics.scheduledMinutes,
      unscheduledMustMinutes: plan.metrics.unscheduledMustMinutes,
      unscheduledShouldMinutes: plan.metrics.unscheduledShouldMinutes,
      unscheduledCouldMinutes: plan.metrics.unscheduledCouldMinutes,
      reserveConsumedMinutes,
      softPreferenceViolations: plan.metrics.softPreferenceViolations,
    },
    issueCodes: [...new Set(plan.issues.map((issue) => issue.code))],
    unscheduled: plan.unscheduled.map((item) => ({
      priority: taskPriorities.get(item.taskId) ?? "could",
      remainingMinutes: item.remainingMinutes,
      reason: item.reason,
    })),
  };
}

export function parseExplanationFacts(value: unknown): ExplanationFacts {
  if (!isRecord(value) || !isRecord(value.metrics) || !Array.isArray(value.unscheduled)) {
    throw new Error("Invalid explanation facts");
  }
  const rawMetrics = value.metrics;
  const states: FeasibilityState[] = ["feasible", "at-risk", "infeasible"];
  if (!states.includes(value.feasibility as FeasibilityState)) {
    throw new Error("Invalid feasibility state");
  }
  if (!Number.isInteger(value.capacityReservePercent) || Number(value.capacityReservePercent) < 0 || Number(value.capacityReservePercent) > 99) {
    throw new Error("Invalid reserve percent");
  }
  const metricKeys = [
    "scheduledMinutes",
    "unscheduledMustMinutes",
    "unscheduledShouldMinutes",
    "unscheduledCouldMinutes",
    "reserveConsumedMinutes",
    "softPreferenceViolations",
  ] as const;
  if (
    !metricKeys.every(
      (key) => Number.isInteger(rawMetrics[key]) && Number(rawMetrics[key]) >= 0,
    )
  ) {
    throw new Error("Invalid explanation metrics");
  }
  // Every metric key was just checked to be a non-negative integer.
  const metrics = rawMetrics as ExplanationFacts["metrics"];

  const validIssues: PlanIssueCode[] = [
    "fixed-event-overlap",
    "must-work-unscheduled",
    "should-work-unscheduled",
    "capacity-reserve-consumed",
    "soft-preference-violated",
  ];
  if (
    !Array.isArray(value.issueCodes) ||
    !value.issueCodes.every((code) => validIssues.includes(code as PlanIssueCode)) ||
    new Set(value.issueCodes).size !== value.issueCodes.length
  ) {
    throw new Error("Invalid issue codes");
  }

  const validPriorities: Priority[] = ["must", "should", "could"];
  const validReasons: UnscheduledReason[] = [
    "no-capacity-before-deadline",
    "no-contiguous-block",
    "hard-constraint-conflict",
  ];
  if (
    value.unscheduled.length > 20 ||
    !value.unscheduled.every(
      (item) =>
        isRecord(item) &&
        validPriorities.includes(item.priority as Priority) &&
        Number.isInteger(item.remainingMinutes) &&
        Number(item.remainingMinutes) >= 0 &&
        validReasons.includes(item.reason as UnscheduledReason),
    )
  ) {
    throw new Error("Invalid unscheduled work facts");
  }

  const unscheduledTotals: Record<Priority, number> = {
    must: 0,
    should: 0,
    could: 0,
  };
  value.unscheduled.forEach((item) => {
    const record = item as { priority: Priority; remainingMinutes: number };
    unscheduledTotals[record.priority] += record.remainingMinutes;
  });
  if (
    unscheduledTotals.must !== metrics.unscheduledMustMinutes ||
    unscheduledTotals.should !== metrics.unscheduledShouldMinutes ||
    unscheduledTotals.could !== metrics.unscheduledCouldMinutes
  ) {
    throw new Error("Unscheduled totals do not match the supplied work facts");
  }

  const issueCodes = new Set(value.issueCodes as PlanIssueCode[]);
  const hasError =
    metrics.unscheduledMustMinutes > 0 ||
    issueCodes.has("fixed-event-overlap");
  const hasWarning =
    metrics.unscheduledShouldMinutes > 0 ||
    metrics.reserveConsumedMinutes > 0 ||
    metrics.softPreferenceViolations > 0;
  const expectedState: FeasibilityState = hasError
    ? "infeasible"
    : hasWarning
      ? "at-risk"
      : "feasible";
  if (value.feasibility !== expectedState) {
    throw new Error("Feasibility state does not match the supplied metrics");
  }

  return value as unknown as ExplanationFacts;
}
