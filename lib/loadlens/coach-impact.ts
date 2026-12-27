import {
  applyCourseCoachAction,
  applyWeeklyCoachAction,
  type CourseCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import type { CourseCoachState, WeeklyCoachState } from "./coach-context.ts";
import { formatDuration } from "./calendar-display.ts";
import type { CoachImpactMetric } from "./coach-contracts.ts";
import {
  analyzeCoursePlan,
  WEEKDAY_NAMES,
} from "./course-planner.ts";
import { planAsOf, planAt, restOfWeek } from "./replan.ts";
import { problemsOf } from "./scheduler.ts";
import { verdictOf } from "./verdict.ts";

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
  const from = restOfWeek(state, state.plan, now).input.settings.horizonStartAt;
  const metrics: CoachImpactMetric[] = [
    metric("weekly.feasibility", "Weekly feasibility", verdictOf(state, beforePlan, from), verdictOf(changedState, afterPlan, from)),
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
  const busiestDays = (analysis: typeof beforeAnalysis) =>
    new Intl.ListFormat("en-US").format(analysis.busiestDays.map((day) => WEEKDAY_NAMES[day])) || "None";
  const metrics: CoachImpactMetric[] = [
    metric("courses.conflict-count", "Schedule conflicts", beforeAnalysis.conflicts.length, afterAnalysis.conflicts.length),
    metric("courses.busiest-day", "Busiest day", busiestDays(beforeAnalysis), busiestDays(afterAnalysis)),
    metric("courses.busiest-day-minutes", "Busiest day occupied minutes", beforeAnalysis.busiestDayMinutes, afterAnalysis.busiestDayMinutes),
    ...WEEKDAY_NAMES.map((name, day) => {
      const planned = (analysis: typeof beforeAnalysis) => formatDuration(analysis.dailyLoad[day].occupiedMinutes);
      return metric(`courses.${name.toLowerCase()}`, `Planned on ${name}`, planned(beforeAnalysis), planned(afterAnalysis));
    }),
    metric("courses.lunch-pressure-days", "Lunch pressure days", beforeAnalysis.lunchPressureDays.length, afterAnalysis.lunchPressureDays.length),
    metric("courses.tight-transitions", "Tight transitions", beforeAnalysis.tightTransitions, afterAnalysis.tightTransitions),
  ];
  return { beforeAnalysis, afterAnalysis, nextState, metrics };
}
