import { createDemoScenario, demoSettings } from "./fixtures.ts";
import type { WeeklyPlannerSnapshot } from "./persistence.ts";
import { studyHours, weekOf } from "./planner-week.ts";
import { withRoutines } from "./routines.ts";
import { buildPlan } from "./scheduler.ts";
import { roundUpToSlot } from "./scheduling-helpers.ts";
import type { PlanningSettings } from "./types.ts";
import { addDays, localDate, mondayOf, toZonedIso, weekDates } from "./zoned-time.ts";

// The weeks that the Weekly Planner can start with when nothing is saved: the
// current week, which holds no work yet, and the demo week.

function startingWeek({
  coreFixedEvents,
  drafts,
  settings,
  tasks,
}: Pick<WeeklyPlannerSnapshot, "coreFixedEvents" | "drafts" | "settings" | "tasks">): WeeklyPlannerSnapshot {
  const week = weekOf(settings);
  return {
    settings,
    coreFixedEvents,
    routineExceptions: {},
    tasks,
    drafts,
    plan: buildPlan({
      fixedEvents: withRoutines(coreFixedEvents, {}, week),
      tasks,
      availability: studyHours(week),
      settings,
    }),
    acceptedPlan: null,
    planSource: "deterministic",
    claudeExplanation: null,
    claudeQualityScore: null,
    claudeGenerationAttempts: null,
    workspaceView: "week",
  };
}

/** The study hours of the week that starts on a Monday, from the first to the last. */
function wholeHorizon(monday: string, timeZone: string) {
  const hours = studyHours({ dates: weekDates(monday), timeZone })
    .filter((window) => window.preference === "allowed");
  return { horizonStartAt: hours[0].startAt, horizonEndAt: hours[hours.length - 1].endAt };
}

/**
 * The week to plan at `now`: the current one from the next quarter hour on,
 * or the next one once the current week's study hours are over.
 */
export function currentWeek(now: number, timeZone: string) {
  const monday = mondayOf(localDate(now, timeZone));
  const from = roundUpToSlot(now);
  let horizon = wholeHorizon(monday, timeZone);
  if (from >= Date.parse(horizon.horizonEndAt)) horizon = wholeHorizon(addDays(monday, 7), timeZone);
  if (from > Date.parse(horizon.horizonStartAt)) horizon.horizonStartAt = toZonedIso(from, timeZone);
  const settings = { ...demoSettings, timezone: timeZone, ...horizon };
  return startingWeek({ coreFixedEvents: [], drafts: [], settings, tasks: [] });
}

export function demoWeek() {
  const { coreFixedEvents, drafts, settings, tasks } = createDemoScenario();
  return startingWeek({ coreFixedEvents, drafts, settings, tasks });
}

/** Whether a week is the demo week, by its fixed dates. */
export function isDemoWeek(settings: PlanningSettings) {
  return Date.parse(settings.horizonStartAt) === Date.parse(demoSettings.horizonStartAt);
}
