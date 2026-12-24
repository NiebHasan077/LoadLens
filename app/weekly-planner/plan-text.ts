// Sentences that describe a plan, shared by the planner's calendar, summary,
// review and save cards.

import { formatTime, formatWeekday } from "@/lib/loadlens/calendar-display";
import { waitingMinutes } from "@/lib/loadlens/later-work";
import type { BlockMove, MoveEffect, PlanComparison } from "@/lib/loadlens/plan-comparison";
import { PREFERRED_HOURS } from "@/lib/loadlens/planner-week";
import { reserveConsumedMinutes } from "@/lib/loadlens/scheduler";
import type { Plan, WorkRhythm } from "@/lib/loadlens/types";
import { localDate } from "@/lib/loadlens/zoned-time";
import { dayName, formatDuration } from "./calendar";

export const LOCAL_PLAN_MESSAGE =
  "The local scheduler built this plan. It works without AI and validates every placement. Choose Plan with AI for an AI-generated schedule.";
export const REST_PLAN_MESSAGE =
  `${LOCAL_PLAN_MESSAGE} Work that has started stays where it is and counts as done, so only the rest is planned again.`;
const TOO_MUCH_WORK_MESSAGE =
  "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.";
const CLASH_MESSAGE =
  "Change or delete one of the events that overlap, and LoadLens plans the week again.";
export const NOTHING_TO_PLAN_MESSAGE =
  "No work is left that still fits the week, so there is nothing for AI to plan.";
export const REQUEST_DROPPED_MESSAGE =
  "You changed what is on screen before the AI plan was ready, so LoadLens dropped that request. Choose Plan with AI to ask again.";
export const BACK_TO_LOCAL_MESSAGE =
  "You are back on the local plan. Choose Plan with AI to see an AI plan again.";

export function engineLabel(isAiPlan: boolean) {
  return `${isAiPlan ? "AI-generated" : "Local scheduler"} · constraints validated`;
}

/** What to do about a plan that is infeasible: too much required work, or events that clash. */
export function infeasiblePlanMessage(plan: Plan) {
  return plan.metrics.unscheduledMustMinutes > 0 ? TOO_MUCH_WORK_MESSAGE : CLASH_MESSAGE;
}

function fitSummary(plan: Plan, work: string) {
  if (plan.feasibility === "infeasible") {
    const missing = plan.metrics.unscheduledMustMinutes;
    return missing > 0
      ? `${formatDuration(missing)} of must-do work cannot fit before its deadline.`
      : "Some of your events overlap, so you cannot make them all.";
  }
  if (plan.feasibility === "at-risk") {
    const reserve = reserveConsumedMinutes(plan);
    if (reserve > 0) {
      return `Required work fits, but it uses ${formatDuration(reserve)} of your protected reserve.`;
    }
    return "Required work fits, but at least one preference or should-do task needs attention.";
  }
  return `All must-do and should-do ${work} fits while preserving your protected capacity.`;
}

export function planSummary(plan: Plan) {
  const waiting = waitingMinutes(plan);
  if (waiting === 0) return fitSummary(plan, "work");
  return `${fitSummary(plan, "work that cannot wait")} ${formatDuration(waiting)} can wait until the week after.`;
}

export function statusLabel(plan: Plan) {
  if (plan.feasibility === "at-risk") return "At risk";
  if (plan.feasibility === "infeasible") return "Needs a change";
  return plan.feasibility[0].toUpperCase() + plan.feasibility.slice(1);
}

export function loadBalanceSummary(plan: Plan) {
  return `Flexible-work peak ${formatDuration(plan.metrics.peakDailyFlexibleMinutes)}; daily spread ${formatDuration(plan.metrics.dailyFlexibleLoadSpreadMinutes)} across ${plan.metrics.activeFlexibleDays} active days.`;
}

export function replacementSummary(current: Plan, accepted: Plan) {
  const scheduledDelta =
    current.metrics.scheduledMinutes - accepted.metrics.scheduledMinutes;
  const unscheduledMustDelta =
    current.metrics.unscheduledMustMinutes -
    accepted.metrics.unscheduledMustMinutes;

  const scheduledText = scheduledDelta
    ? `${formatDuration(Math.abs(scheduledDelta))} ${scheduledDelta > 0 ? "more" : "less"} flexible work is placed`
    : "The same amount of flexible work is placed";
  const riskText = unscheduledMustDelta
    ? `${formatDuration(Math.abs(unscheduledMustDelta))} ${unscheduledMustDelta > 0 ? "more" : "less"} must-do work is unscheduled`
    : "must-do shortfall is unchanged";
  return `${scheduledText}; ${riskText}.`;
}

/** How many blocks the AI plan starts at another time than the local plan. */
export function movesSummary({ moves }: PlanComparison, plan: Plan) {
  if (moves.length === 0) return "Every block starts at the same time as in the local plan.";
  return `${moves.length} of ${plan.blocks.length} blocks ${moves.length === 1 ? "starts" : "start"} at another time than in the local plan.`;
}

function dayAndTime(instant: string, timeZone: string) {
  return `${formatWeekday(instant, timeZone)} ${formatTime(instant, timeZone)}`;
}

/** A moved block's own time and the one it has in the local plan. */
export function moveTimes({ block, from }: BlockMove, timeZone: string) {
  const now = dayAndTime(block.startAt, timeZone);
  return from === null ? now : `${now} instead of ${dayAndTime(from, timeZone)}`;
}

/** The mark of a moved block in the calendar, in words. */
export function moveLabel({ from }: BlockMove, timeZone: string) {
  return from === null ? "not in the local plan" : `moved from ${dayAndTime(from, timeZone)}`;
}

/** What a moved block gains and loses by its other time. */
export function moveReasons({ effects, from }: BlockMove, { busiestDays }: PlanComparison, timeZone: string) {
  if (from === null) return "The local plan divides this work differently.";
  const reasons: Record<MoveEffect, string> = {
    "off-busiest-day": `Takes work off ${dayName(localDate(from, timeZone))}, ${
      busiestDays.length === 1 ? "the busiest day" : "one of the busiest days"}.`,
    "into-preferred-hours": `Now within ${PREFERRED_HOURS.label}.`,
    "out-of-preferred-hours": `Now outside ${PREFERRED_HOURS.label}.`,
    "into-work-rhythm": "Now fits your work rhythm.",
    "out-of-work-rhythm": "No longer fits your work rhythm.",
    sooner: "Comes sooner.",
    later: "Comes later.",
  };
  return effects.map((effect) => reasons[effect]).join(" ");
}

/** The numbers of an AI plan beside those of the local plan. */
export function comparisonRows(plan: Plan, localPlan: Plan, workRhythm: WorkRhythm) {
  const row = (label: string, valueOf: (plan: Plan) => number | string) =>
    ({ ai: valueOf(plan), label, local: valueOf(localPlan) });
  const usesReserve = [plan, localPlan].some((either) => reserveConsumedMinutes(either) > 0);
  return [
    row(`Blocks outside ${PREFERRED_HOURS.label}`, ({ metrics }) => metrics.softPreferenceViolations),
    ...(workRhythm === "flexible"
      ? []
      : [row("Blocks outside your work rhythm", ({ metrics }) => metrics.workRhythmViolations)]),
    row("Work on the busiest day", ({ metrics }) => formatDuration(metrics.peakDailyFlexibleMinutes)),
    row("Gap between the busiest and the lightest day", ({ metrics }) =>
      formatDuration(metrics.dailyFlexibleLoadSpreadMinutes)),
    ...(usesReserve
      ? [row("Protected reserve used", (either) => formatDuration(reserveConsumedMinutes(either)))]
      : []),
  ];
}
