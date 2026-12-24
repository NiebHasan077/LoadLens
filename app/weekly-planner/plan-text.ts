// Sentences that describe a plan, shared by the planner's summary, review and save cards.

import { waitingMinutes } from "@/lib/loadlens/later-work";
import type { Plan } from "@/lib/loadlens/types";
import { formatDuration } from "./calendar";

export const LOCAL_PLAN_MESSAGE =
  "The local scheduler built this plan. It works without AI and validates every placement. Choose Plan with AI for an AI-generated schedule.";
export const REST_PLAN_MESSAGE =
  `${LOCAL_PLAN_MESSAGE} Work that has started stays where it was and counts as done; only the rest was planned again.`;
const TOO_MUCH_WORK_MESSAGE =
  "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.";
const CLASH_MESSAGE =
  "Change or delete one of the events that overlap, and LoadLens plans the week again.";
export const NOTHING_TO_PLAN_MESSAGE =
  "No work is left that still fits the week, so there is nothing for AI to plan.";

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
    const reserve = plan.issues.find(
      (issue) => issue.code === "capacity-reserve-consumed",
    )?.minutes;
    if (reserve) {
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
