import { DAY_NAMES } from "./calendar-display.ts";
import {
  changesWhatIsImported,
  CoachChangeProblem,
  validateCourseCoachIntent,
  validateWeeklyCoachIntent,
  type ValidatedCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import { groundedAnswer, type CoachGroundedAnswer } from "./coach-answer.ts";
import type { CoachContext } from "./coach-context.ts";
import type {
  CoachClarification,
  CoachLimitation,
  CoachModelOutput,
  CoachProposalIntent,
} from "./coach-contracts.ts";
import { answerAboutWaiting, askForLength } from "./coach-estimate.ts";
import {
  compareCourseCoachImpact,
  compareWeeklyCoachImpact,
} from "./coach-impact.ts";
import type { CoachRequest } from "./coach-request.ts";
import {
  courseChangeInWords,
  effectsInWords,
  weeklyChangeInWords,
  type ChangeInWords,
  type EffectInWords,
} from "./coach-words.ts";
import { canBeCancelled } from "./new-week.ts";
import { problemsOf } from "./scheduler.ts";
import { haveOneName } from "./same-work.ts";
import { isSample, supplierOf } from "./source.ts";
import { localDate } from "./zoned-time.ts";

export type CoachChangeProposal = ChangeInWords & {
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
  impact: EffectInWords[];
  warnings: string[];
};

export type CoachSuccessfulResponse =
  | CoachGroundedAnswer
  | CoachClarification
  | CoachLimitation
  | CoachChangeProposal;

export type CoachResponseBuildOptions = {
  createId: (prefix: string) => string;
  /** The time of the answer, at which a change to the week is replanned too, in milliseconds. */
  now: number;
};

function warningsForWeekly(
  before: ReturnType<typeof compareWeeklyCoachImpact>["beforePlan"],
  after: ReturnType<typeof compareWeeklyCoachImpact>["afterPlan"],
) {
  const warnings: string[] = [];
  if (after.metrics.unscheduledMustMinutes > before.metrics.unscheduledMustMinutes) {
    warnings.push("This change leaves more must-do work unscheduled.");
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

/** For a change to what an item already is. */
function nothingToChange(name: string): CoachClarification {
  return { type: "clarification", message: `${name} is already like that. What should I change about it?` };
}

/**
 * The change as LoadLens takes it. Only a class or a work shift comes back by itself in the week after, so
 * to cancel anything else is to delete it. The model may have written that it comes back, so LoadLens says it.
 */
function deleteInstead(request: CoachRequest, context: CoachContext, output: CoachProposalIntent): CoachProposalIntent {
  if (request.planner !== "weekly" || output.operation !== "cancel") return output;
  const { fixedEvents } = request.state;
  if (fixedEvents.some((event) => event.id === output.targetId && canBeCancelled(event))) return output;
  const title = context.items.find(({ id }) => id === output.targetId)?.title;
  return {
    ...output,
    operation: "delete",
    message: `Only a class or a work shift can be canceled for one week, so this deletes ${title}.`,
  };
}

/**
 * The change as LoadLens takes it. A new task with the name and the day of a deadline that waits for an
 * estimate is no other work, so it is the estimate, whatever hour of that day it is due. Beside the task
 * the deadline would go on waiting.
 */
function estimateInstead(request: CoachRequest, context: CoachContext, output: CoachProposalIntent): CoachProposalIntent {
  const { changes: { deadlineAt, title }, itemKind, operation } = output;
  if (request.planner !== "weekly" || operation !== "create" || itemKind !== "flexible-task" || !title || !deadlineAt) {
    return output;
  }
  const { settings, waitingDeadlines = [] } = request.state;
  const day = localDate(deadlineAt, settings.timezone);
  const same = waitingDeadlines.filter((waiting) => isKnownToWait(context, waiting.id)
    && haveOneName(waiting.title, title) && localDate(waiting.deadlineAt, settings.timezone) === day);
  return same.length === 0 ? output : {
    ...output,
    message: `${same[0].title} waits for your estimate already. This plans it, and its deadline stays as it is.`,
    operation: "update",
    itemKind: "waiting-deadline",
    // Two courses can both have a "Homework 3" for one day.
    targetId: same.length === 1 ? same[0].id : null,
    changes: { ...output.changes, deadlineAt: null, title: null },
  };
}

/** For an event that is canceled this time and takes place after all. */
function whenItTakesPlace(title: string): CoachLimitation {
  return {
    type: "limitation",
    message: `${title} is canceled this time. When it takes place after all, put it back in the planner, in the list of what is canceled.`,
  };
}

/** What the student hears when they want something else of an event that is canceled this time, or null. */
function aboutCancelled(request: CoachRequest, { operation, targetId }: CoachProposalIntent): CoachLimitation | null {
  const cancelled = request.planner === "weekly" && operation !== "create"
    ? request.state.cancelled?.find(({ id }) => id === targetId)
    : undefined;
  if (!cancelled) return null;
  const { title } = cancelled;
  switch (operation) {
    case "cancel": return { type: "limitation", message: `${title} is canceled this time already.` };
    case "delete": return {
      type: "limitation",
      message: `${title} is canceled this time. To give it up for good, first put it back in the planner, in the list of what is canceled, and then delete it.`,
    };
    default: return whenItTakesPlace(title);
  }
}

function targetResponse(context: CoachContext, output: CoachProposalIntent): CoachClarification | null {
  if (output.operation === "create") return null;
  const matches = context.items.filter((item) =>
    item.id === output.targetId && item.kind === output.itemKind,
  );
  return matches.length === 1 ? null : {
    type: "clarification",
    message: "I could not safely match that request to one current calendar item. Please name or select it again.",
  };
}

/**
 * What the student hears where no event can be canceled for one week, or null. A course draft has only one
 * week, and a page from before LoadLens could cancel would delete the class for good.
 */
function cannotCancelHere(request: CoachRequest, context: CoachContext, output: CoachProposalIntent): CoachLimitation | null {
  if (output.operation !== "cancel" || (request.planner === "weekly" && request.state.cancelled)) return null;
  const title = context.items.find(({ id }) => id === output.targetId)?.title;
  return {
    type: "limitation",
    message: request.planner === "weekly"
      ? `This page is from before LoadLens could cancel ${title} for one week. Reload the page, then ask again.`
      : `The Course Planner holds one week for the whole semester, so ${title} cannot be canceled for one week alone. To take it out for good, ask me to delete it.`,
  };
}

/** What the student hears when a new event is one that is canceled this time, or null. With both of them the week after has two. */
function putBackInstead(request: CoachRequest, { changes, itemKind, operation }: CoachProposalIntent): CoachLimitation | null {
  const { endAt, startAt, title } = changes;
  if (request.planner !== "weekly" || operation !== "create" || itemKind !== "fixed-event" || !title || !startAt || !endAt) {
    return null;
  }
  const [start, end] = [startAt, endAt].map((time) => Date.parse(time));
  const cancelled = request.state.cancelled?.find((event) => haveOneName(event.title, title)
    && Date.parse(event.startAt) < end && start < Date.parse(event.endAt));
  return cancelled ? whenItTakesPlace(cancelled.title) : null;
}

/**
 * What the student hears when they want to change what the week has from elsewhere, or null. Of a
 * task that is its name and its deadline, and of an event all but whether it takes place this time.
 */
function importedItemLimitation(request: CoachRequest, output: CoachProposalIntent): CoachLimitation | null {
  if (request.planner !== "weekly" || output.operation === "cancel") return null;
  const { fixedEvents, tasks } = request.state;
  const task = tasks.find(({ id }) => id === output.targetId);
  const item = task ?? fixedEvents.find(({ id }) => id === output.targetId);
  if (!item || item.source.kind === "manual" || (task && !changesWhatIsImported(task, output))) return null;
  const isDeletion = output.operation === "delete";
  const refused = isDeletion ? "remove it" : `change ${task ? "its name or its deadline" : "it"}`;
  const instead = isDeletion && isSample(item.source) ? "" : " You can do that in the planner.";
  return {
    type: "limitation",
    message: `${item.title} comes from ${supplierOf(item.source)}, so the Coach cannot ${refused}.${instead}`,
  };
}

/** Whether the Coach Context has this deadline as one without an estimate. Once it is over, it has not. */
function isKnownToWait(context: CoachContext, deadlineId: string | null) {
  return context.items.some(({ id, kind }) => id === deadlineId && kind === "waiting-deadline");
}

/** The deadline without an estimate that a proposal is about, which the model may also take for a task. */
function waitingTarget(request: CoachRequest, context: CoachContext, { targetId }: CoachProposalIntent) {
  return request.planner === "weekly" && isKnownToWait(context, targetId)
    ? request.state.waitingDeadlines?.find(({ id }) => id === targetId)
    : undefined;
}

/** The task that a proposal changes, if it is one. */
function targetTask(request: CoachRequest, { targetId }: CoachProposalIntent) {
  return request.planner === "weekly" ? request.state.tasks.find(({ id }) => id === targetId) : undefined;
}

const CLOCK_TIME_PATTERN = /\b(?:[01]?\d|2[0-3]):[0-5]\d\b|\b(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?)\b|\b(?:noon|midnight)\b/gi;
const DAY_PATTERN = /\b(today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\b/g;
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

/** The days that a message names, each once, as a question can name them: "on Thursday" or "tomorrow". */
function requestedDays(message: string) {
  const words = message.toLowerCase().match(DAY_PATTERN) ?? [];
  return [...new Set(words.map((word) => {
    const weekday = DAY_NAMES.find((name) => name.toLowerCase().startsWith(word.slice(0, 3)));
    return weekday ? `on ${weekday}` : word;
  }))];
}

function moveTimeClarification(
  request: CoachRequest,
  context: CoachContext,
  output: CoachProposalIntent,
): CoachClarification | null {
  if (
    request.planner !== "weekly" ||
    output.operation !== "update" ||
    (output.itemKind !== "fixed-event" && output.itemKind !== "flexible-task") ||
    PRESERVE_TIME_PATTERN.test(request.message)
  ) return null;

  const days = requestedDays(request.message);
  const moveRequest = MOVE_PATTERN.test(request.message) || followsMoveClarification(request);
  const explicitTimes = request.message.match(CLOCK_TIME_PATTERN)?.length ?? 0;
  if (days.length === 0 || !moveRequest || explicitTimes > 0) return null;

  const changesSchedule = output.itemKind === "fixed-event"
    ? output.changes.startAt !== null || output.changes.endAt !== null
    : output.changes.earliestStartAt !== null || output.changes.deadlineAt !== null;
  if (!changesSchedule) return null;

  const target = context.items.find((item) =>
    item.id === output.targetId && item.kind === output.itemKind,
  );
  const name = target?.title ?? "that item";
  // Which of two days is the new one, only the student knows.
  const when = days.length === 1 ? ` ${days[0]}` : "";
  const keepsDeadline = target?.kind === "flexible-task" && target.sourceKind !== "manual";
  return output.itemKind === "fixed-event"
    ? {
        type: "clarification",
        message: `What start and end time should ${name} use${when}?`,
      }
    : {
        type: "clarification",
        message: `What earliest start time${keepsDeadline ? "" : " and deadline"} should I set for ${name}${when}?`,
      };
}

function fixedEventTimeClarification(
  request: CoachRequest,
  context: CoachContext,
  output: CoachProposalIntent,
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
  return requestedDays(message).length === 1 && /\b(move|change|resize|delete|remove|shift|cancel\w*)\b/.test(normalized);
}

export function buildCoachResponse(
  request: CoachRequest,
  context: CoachContext,
  modelOutput: CoachModelOutput,
  options: CoachResponseBuildOptions,
): CoachSuccessfulResponse {
  if (modelOutput.type === "answer") return groundedAnswer(context, modelOutput, options.now);
  if (modelOutput.type === "clarification" || modelOutput.type === "limitation") return modelOutput;

  const cancelled = aboutCancelled(request, modelOutput);
  if (cancelled) return cancelled;
  const output = estimateInstead(request, context, deleteInstead(request, context, modelOutput));
  const [task, waiting] = [targetTask(request, output), waitingTarget(request, context, output)];
  const answerInstead = waiting
    ? answerAboutWaiting(waiting, output, request)
    : targetResponse(context, output)
      ?? cannotCancelHere(request, context, output)
      ?? importedItemLimitation(request, output)
      ?? putBackInstead(request, output)
      ?? (task ? askForLength(task, output, request) : null)
      ?? moveTimeClarification(request, context, output)
      ?? fixedEventTimeClarification(request, context, output);
  if (answerInstead) return answerInstead;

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
    const displayName = action.before?.title ?? action.after?.title ?? "New item";
    const change = weeklyChangeInWords(action, request.state.settings.timezone, options.now);
    if (!change) return nothingToChange(displayName);
    const comparison = compareWeeklyCoachImpact(request.state, action, options.now);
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
      ...change,
      impact: effectsInWords(comparison.metrics),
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
  const displayName = action.before?.title ?? action.after?.title ?? "New item";
  const change = courseChangeInWords(action);
  if (!change) return nothingToChange(displayName);
  const comparison = compareCourseCoachImpact(request.state, action);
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
    ...change,
    impact: effectsInWords(comparison.metrics),
    warnings: warningsForCourse(comparison.beforeAnalysis, comparison.afterAnalysis),
  };
}
