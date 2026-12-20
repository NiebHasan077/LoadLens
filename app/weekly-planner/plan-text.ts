// Sentences that describe a plan, shared by the planner's summary, review and save cards.

import type { Plan } from "@/lib/loadlens/types";
import { formatDuration } from "./calendar";

export function planSummary(plan: Plan) {
  if (plan.feasibility === "infeasible") {
    return `${formatDuration(plan.metrics.unscheduledMustMinutes)} of must-do work cannot fit before its deadline.`;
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
  return "All must-do and should-do work fits while preserving your protected capacity.";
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
