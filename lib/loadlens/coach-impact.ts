import {
  applyCourseCoachAction,
  applyWeeklyCoachAction,
  type CourseCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import type { CourseCoachState, WeeklyCoachState } from "./coach-context.ts";
import type { CoachImpactMetric } from "./coach-contracts.ts";
import {
  analyzeCoursePlan,
  WEEKDAY_NAMES,
} from "./course-planner.ts";
import { planAsOf, planAt } from "./replan.ts";
import { problemsOf } from "./scheduler.ts";

function metric(
  id: string,
  label: string,
  before: string | number,
  after: string | number,
): CoachImpactMetric {
  return { id, label, before, after };
}

/** Applies the change to the week and replans it, beside the plan it had, both as of `now`. */
export function compareWeeklyCoachImpact(
  state: WeeklyCoachState,
  action: WeeklyCoachAction,
  now: number,
) {
  const changedState = applyWeeklyCoachAction(state, action);
  const afterPlan = planAt({
    fixedEvents: changedState.fixedEvents,
    tasks: changedState.tasks,
    availability: changedState.availability,
    settings: changedState.settings,
  }, state.plan, now);
  const beforePlan = planAsOf(state, state.plan, now);
  const metrics: CoachImpactMetric[] = [
    metric("weekly.feasibility", "Weekly feasibility", beforePlan.feasibility, afterPlan.feasibility),
    metric("weekly.scheduled-minutes", "Flexible work scheduled minutes", beforePlan.metrics.scheduledMinutes, afterPlan.metrics.scheduledMinutes),
    metric("weekly.breathing-room", "Weekly breathing room minutes", beforePlan.metrics.reservedMinutes, afterPlan.metrics.reservedMinutes),
    metric("weekly.unscheduled-must", "Unscheduled Must minutes", beforePlan.metrics.unscheduledMustMinutes, afterPlan.metrics.unscheduledMustMinutes),
    metric("weekly.balance-gap", "Workload balance gap minutes", beforePlan.metrics.dailyFlexibleLoadSpreadMinutes, afterPlan.metrics.dailyFlexibleLoadSpreadMinutes),
    metric("weekly.peak-load", "Peak daily flexible minutes", beforePlan.metrics.peakDailyFlexibleMinutes, afterPlan.metrics.peakDailyFlexibleMinutes),
    metric("weekly.issue-count", "Planning issues", problemsOf(beforePlan).length, problemsOf(afterPlan).length),
  ];
  return {
    beforePlan,
    afterPlan,
    nextState: { ...changedState, plan: afterPlan },
    metrics,
  };
}

export function compareCourseCoachImpact(
  state: CourseCoachState,
  action: CourseCoachAction,
) {
  const nextState = applyCourseCoachAction(state, action);
  const beforeAnalysis = analyzeCoursePlan(state.selectedCourses, state.commitments);
  const afterAnalysis = analyzeCoursePlan(nextState.selectedCourses, nextState.commitments);
  const dailyLoadSummary = (analysis: typeof beforeAnalysis) => analysis.dailyLoad
    .map((day) => `${WEEKDAY_NAMES[day.day]} ${day.occupiedMinutes}m`)
    .join(", ");
  const busiestDays = (analysis: typeof beforeAnalysis) =>
    analysis.busiestDays.map((day) => WEEKDAY_NAMES[day]).join(", ") || "None";
  const metrics: CoachImpactMetric[] = [
    metric("courses.conflict-count", "Schedule conflicts", beforeAnalysis.conflicts.length, afterAnalysis.conflicts.length),
    metric("courses.busiest-day", "Busiest day", busiestDays(beforeAnalysis), busiestDays(afterAnalysis)),
    metric("courses.busiest-day-minutes", "Busiest day occupied minutes", beforeAnalysis.busiestDayMinutes, afterAnalysis.busiestDayMinutes),
    metric("courses.daily-load", "Daily occupied minutes", dailyLoadSummary(beforeAnalysis), dailyLoadSummary(afterAnalysis)),
    metric("courses.lunch-pressure-days", "Lunch pressure days", beforeAnalysis.lunchPressureDays.length, afterAnalysis.lunchPressureDays.length),
    metric("courses.tight-transitions", "Tight transitions", beforeAnalysis.tightTransitions, afterAnalysis.tightTransitions),
  ];
  return { beforeAnalysis, afterAnalysis, nextState, metrics };
}
