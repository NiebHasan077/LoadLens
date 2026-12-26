import {
  CoachChangeProblem,
  validateCourseCoachIntent,
  validateWeeklyCoachIntent,
  type CourseCoachAction,
  type ValidatedCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import type {
  CoachContext,
  CoachFact,
} from "./coach-context.ts";
import type {
  CoachAnswer,
  CoachClarification,
  CoachImpactMetric,
  CoachLimitation,
  CoachModelOutput,
} from "./coach-contracts.ts";
import {
  compareCourseCoachImpact,
  compareWeeklyCoachImpact,
} from "./coach-impact.ts";
import type { CoachRequest } from "./coach-request.ts";
import { WEEKDAY_NAMES } from "./course-planner.ts";
import { problemsOf } from "./scheduler.ts";

export type CoachGroundedAnswer = CoachAnswer & {
  facts: CoachFact[];
};

export type CoachChangeProposal = {
  type: "change_proposal";
  message: string;
  id: string;
  planner: CoachRequest["planner"];
  baseStateFingerprint: string;
  requestedSummary: string;
  target: {
    id: string;
    kind: ValidatedCoachAction["itemKind"];
    displayName: string;
  };
  operation: ValidatedCoachAction["operation"];
  action: ValidatedCoachAction;
  before: Array<{ label: string; value: string }>;
  after: Array<{ label: string; value: string }>;
  impact: CoachImpactMetric[];
  warnings: string[];
};

export type CoachSuccessfulResponse =
  | CoachGroundedAnswer
  | CoachClarification
  | CoachLimitation
  | CoachChangeProposal;

export type CoachResponseBuildOptions = {
  createId: (prefix: string) => string;
  /** The time that a change to the week is replanned at, in milliseconds. */
  now: number;
};

function formatValue(value: unknown) {
  if (value === undefined || value === null || value === "") return "Not set";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function fixedEventFields(item: NonNullable<Extract<WeeklyCoachAction, { itemKind: "fixed-event" }>["before"]>) {
  return [
    { label: "Name", value: item.title },
    { label: "Starts", value: item.startAt },
    { label: "Ends", value: item.endAt },
    { label: "Category", value: item.category },
    { label: "Location", value: formatValue(item.location) },
  ];
}

function flexibleTaskFields(item: NonNullable<Extract<WeeklyCoachAction, { itemKind: "flexible-task" }>["before"]>) {
  return [
    { label: "Name", value: item.title },
    { label: "Earliest start", value: item.earliestStartAt },
    { label: "Deadline", value: item.deadlineAt },
    { label: "Estimated minutes", value: formatValue(item.estimatedMinutes) },
    { label: "Priority", value: item.priority },
    {
      label: "Splitting",
      value: item.splitting.allowed
        ? `Allowed; minimum ${item.splitting.minimumBlockMinutes} minutes`
        : "Not allowed",
    },
    { label: "Preferred location", value: formatValue(item.preferredLocation) },
  ];
}

function commitmentFields(item: NonNullable<CourseCoachAction["before"]>) {
  const meetings = item.meetings.map((meeting) =>
    `${WEEKDAY_NAMES[meeting.day]} ${meeting.startMinute}-${meeting.endMinute}`,
  );
  return [
    { label: "Name", value: item.title },
    { label: "Weekly times", value: meetings.join(", ") },
    { label: "Workload", value: item.effort },
  ];
}

function actionFields(action: ValidatedCoachAction, side: "before" | "after") {
  const missing = [{
    label: "Status",
    value: side === "before" ? "Not on the calendar" : "Deleted",
  }];
  // Read the item after checking the kind, so each branch gets its own type.
  if (action.itemKind === "fixed-event") {
    const item = action[side];
    return item ? fixedEventFields(item) : missing;
  }
  if (action.itemKind === "flexible-task") {
    const item = action[side];
    return item ? flexibleTaskFields(item) : missing;
  }
  const item = action[side];
  return item ? commitmentFields(item) : missing;
}

function warningsForWeekly(
  before: ReturnType<typeof compareWeeklyCoachImpact>["beforePlan"],
  after: ReturnType<typeof compareWeeklyCoachImpact>["afterPlan"],
) {
  const warnings: string[] = [];
  if (after.metrics.unscheduledMustMinutes > before.metrics.unscheduledMustMinutes) {
    warnings.push("This change leaves more Must-do work unscheduled.");
  }
  if (after.metrics.dailyFlexibleLoadSpreadMinutes > before.metrics.dailyFlexibleLoadSpreadMinutes) {
    warnings.push("This change makes flexible work less evenly distributed.");
  }
  if (problemsOf(after).length > problemsOf(before).length) {
    warnings.push("This change introduces additional planning issues.");
  }
  return warnings;
}

function warningsForCourse(
  before: ReturnType<typeof compareCourseCoachImpact>["beforeAnalysis"],
  after: ReturnType<typeof compareCourseCoachImpact>["afterAnalysis"],
) {
  const warnings: string[] = [];
  if (after.conflicts.length > before.conflicts.length) {
    warnings.push("This change introduces a schedule conflict.");
  }
  if (after.lunchPressureDays.length > before.lunchPressureDays.length) {
    warnings.push("This change adds lunch-window pressure.");
  }
  return warnings;
}

function groundedAnswer(context: CoachContext, answer: CoachAnswer): CoachGroundedAnswer {
  if (/\d/.test(answer.message)) {
    throw new Error("Coach answer contains an ungrounded numeric claim");
  }
  const factsById = new Map(context.facts.map((fact) => [fact.id, fact]));
  const facts = answer.citedFactIds.map((id) => {
    const fact = factsById.get(id);
    if (!fact) throw new Error("Coach answer cites an unknown fact");
    return structuredClone(fact);
  });
  return { ...answer, facts };
}

function targetResponse(
  context: CoachContext,
  output: Extract<CoachModelOutput, { type: "change_proposal" }>,
): CoachClarification | CoachLimitation | null {
  if (output.operation === "create") return null;
  const matches = context.items.filter((item) =>
    item.id === output.targetId && item.kind === output.itemKind,
  );
  if (matches.length !== 1) {
    return {
      type: "clarification",
      message: "I could not safely match that request to one current calendar item. Please name or select it again.",
    };
  }
  if (!matches[0].editable) {
    return {
      type: "limitation",
      message: `${matches[0].title} is read-only in LoadLens Coach. You can review it, but the Coach cannot change it.`,
    };
  }
  return null;
}

const CLOCK_TIME_PATTERN = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\b(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?)\b|\b(?:noon|midnight)\b/gi;
const WEEKDAY_PATTERN = /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b/gi;
const MOVE_PATTERN = /\b(move|shift|reschedule)\b/i;
const PRESERVE_TIME_PATTERN = /\b(?:keep|use)\s+(?:the\s+)?(?:same|current|existing)\s+(?:time|hours?)\b|\bwithout changing (?:the )?time\b/i;

function latestMessage(request: CoachRequest, role: "student" | "coach") {
  return [...request.recentMessages]
    .reverse()
    .find((message) => message.role === role)?.text ?? "";
}

function followsMoveClarification(request: CoachRequest) {
  const latestCoachMessage = latestMessage(request, "coach");
  const latestStudentMessage = latestMessage(request, "student");
  return (
    /\b(day|date|weekday|when|time|window|deadline|start|end)\b/i.test(latestCoachMessage) &&
    MOVE_PATTERN.test(latestStudentMessage)
  );
}

function requestedWeekday(message: string) {
  const match = message.match(WEEKDAY_PATTERN)?.[0];
  if (!match) return null;
  const names: Record<string, string> = {
    mon: "Monday",
    tue: "Tuesday",
    wed: "Wednesday",
    thu: "Thursday",
    fri: "Friday",
    sat: "Saturday",
    sun: "Sunday",
  };
  return names[match.slice(0, 3).toLocaleLowerCase()] ?? match;
}

function moveTimeClarification(
  request: CoachRequest,
  context: CoachContext,
  output: Extract<CoachModelOutput, { type: "change_proposal" }>,
): CoachClarification | null {
  if (
    request.planner !== "weekly" ||
    output.operation !== "update" ||
    (output.itemKind !== "fixed-event" && output.itemKind !== "flexible-task") ||
    PRESERVE_TIME_PATTERN.test(request.message)
  ) return null;

  const weekday = requestedWeekday(request.message);
  const moveRequest = MOVE_PATTERN.test(request.message) || followsMoveClarification(request);
  const explicitTimes = request.message.match(CLOCK_TIME_PATTERN)?.length ?? 0;
  if (!weekday || !moveRequest || explicitTimes > 0) return null;

  const changesSchedule = output.itemKind === "fixed-event"
    ? output.changes.startAt !== null || output.changes.endAt !== null
    : output.changes.earliestStartAt !== null || output.changes.deadlineAt !== null;
  if (!changesSchedule) return null;

  const target = context.items.find((item) =>
    item.id === output.targetId && item.kind === output.itemKind,
  );
  const name = target?.title ?? "that item";
  return output.itemKind === "fixed-event"
    ? {
        type: "clarification",
        message: `What start and end time should ${name} use on ${weekday}?`,
      }
    : {
        type: "clarification",
        message: `What earliest start time and deadline should I set for ${name} on ${weekday}?`,
      };
}

function fixedEventTimeClarification(
  request: CoachRequest,
  context: CoachContext,
  output: Extract<CoachModelOutput, { type: "change_proposal" }>,
): CoachClarification | null {
  if (
    request.planner !== "weekly" ||
    output.operation !== "update" ||
    output.itemKind !== "fixed-event" ||
    output.changes.startAt === null ||
    PRESERVE_TIME_PATTERN.test(request.message)
  ) return null;

  const latestCoachMessage = latestMessage(request, "coach");
  const answeringEndQuestion = /\bwhat\s+time\b.*\bend\b|\bwhen\b.*\bend\b/i.test(latestCoachMessage);
  const explicitTimes = request.message.match(CLOCK_TIME_PATTERN)?.length ?? 0;
  if (explicitTimes >= 2 || answeringEndQuestion) return null;

  const target = context.items.find((item) =>
    item.id === output.targetId && item.kind === output.itemKind,
  );
  return {
    type: "clarification",
    message: `What time should ${target?.title ?? "that event"} end?`,
  };
}

function requestsOneRecurringOccurrence(message: string) {
  const normalized = message.toLocaleLowerCase();
  if (/\b(one|single)\s+(occurrence|session|meeting)\b/.test(normalized)) return true;
  if (/\b(all|every|each|both|whole)\b/.test(normalized)) return false;
  const weekdays = new Set(
    [...normalized.matchAll(WEEKDAY_PATTERN)].map((match) => match[0].slice(0, 3)),
  );
  return weekdays.size === 1 && /\b(move|change|resize|delete|remove|shift)\b/.test(normalized);
}

export function buildCoachResponse(
  request: CoachRequest,
  context: CoachContext,
  output: CoachModelOutput,
  options: CoachResponseBuildOptions,
): CoachSuccessfulResponse {
  if (output.type === "answer") return groundedAnswer(context, output);
  if (output.type === "clarification" || output.type === "limitation") return output;

  const safeTargetResponse = targetResponse(context, output);
  if (safeTargetResponse) return safeTargetResponse;
  const missingMoveTime = moveTimeClarification(request, context, output);
  if (missingMoveTime) return missingMoveTime;
  const timeClarification = fixedEventTimeClarification(request, context, output);
  if (timeClarification) return timeClarification;

  const newItemId = output.operation === "create"
    ? options.createId("coach-item")
    : undefined;
  const proposalId = options.createId("coach-proposal");

  if (request.planner === "weekly") {
    let action: WeeklyCoachAction;
    try {
      action = validateWeeklyCoachIntent(request.state, output, { newItemId });
    } catch (error) {
      if (error instanceof CoachChangeProblem) return { type: "clarification", message: error.message };
      throw error;
    }
    const comparison = compareWeeklyCoachImpact(request.state, action, options.now);
    const displayName = action.before?.title ?? action.after?.title ?? "New item";
    return {
      type: "change_proposal",
      message: output.message,
      id: proposalId,
      planner: request.planner,
      baseStateFingerprint: context.stateFingerprint,
      requestedSummary: request.message,
      target: { id: action.targetId, kind: action.itemKind, displayName },
      operation: action.operation,
      action,
      before: actionFields(action, "before"),
      after: actionFields(action, "after"),
      impact: comparison.metrics,
      warnings: warningsForWeekly(comparison.beforePlan, comparison.afterPlan),
    };
  }

  if (
    output.itemKind === "weekly-commitment" &&
    output.operation !== "create" &&
    requestsOneRecurringOccurrence(request.message)
  ) {
    const current = request.state.commitments.find(
      (commitment) => commitment.id === output.targetId,
    );
    if (current && current.meetings.length > 1) {
      return {
        type: "limitation",
        message: `${current.title} repeats on several days. The MVP can change every occurrence together, but it cannot safely change only one occurrence.`,
      };
    }
  }

  const action = validateCourseCoachIntent(request.state, output, { newItemId });
  const comparison = compareCourseCoachImpact(request.state, action);
  const displayName = action.before?.title ?? action.after?.title ?? "New item";
  return {
    type: "change_proposal",
    message: output.message,
    id: proposalId,
    planner: request.planner,
    baseStateFingerprint: context.stateFingerprint,
    requestedSummary: request.message,
    target: { id: action.targetId, kind: action.itemKind, displayName },
    operation: action.operation,
    action,
    before: actionFields(action, "before"),
    after: actionFields(action, "after"),
    impact: comparison.metrics,
    warnings: warningsForCourse(comparison.beforeAnalysis, comparison.afterAnalysis),
  };
}
