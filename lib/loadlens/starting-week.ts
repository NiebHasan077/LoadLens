import { createDemoScenario, demoSettings, isDemoWeek } from "./fixtures.ts";
import type { WeeklyPlannerSnapshot } from "./persistence.ts";
import { studyHours, weekOf } from "./planner-week.ts";
import { planAt } from "./replan.ts";
import { withRoutines } from "./routines.ts";
import { roundUpToSlot } from "./scheduling-helpers.ts";
import type { PlanningSettings } from "./types.ts";
import { addDays, localDate, mondayOf, toZonedIso, weekDates } from "./zoned-time.ts";

// The weeks that the Weekly Planner can start with when nothing is saved: the
// current week, which holds no work yet, and the demo week.

function startingWeek(
  { coreFixedEvents, drafts, settings, tasks }:
    Pick<WeeklyPlannerSnapshot, "coreFixedEvents" | "drafts" | "settings" | "tasks">,
  now: number,
): WeeklyPlannerSnapshot {
  const week = weekOf(settings);
  return {
    settings,
    coreFixedEvents,
    routineExceptions: {},
    tasks,
    drafts,
    plan: planAt({
      fixedEvents: withRoutines(coreFixedEvents, {}, week),
      tasks,
      availability: studyHours(week),
      settings,
    }, null, now),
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

/** The week to plan at `now`: the current one, or the next one once its study hours are over. */
export function currentWeek(now: number, timeZone: string) {
  const monday = mondayOf(localDate(now, timeZone));
  const thisWeek = wholeHorizon(monday, timeZone);
  const isOver = roundUpToSlot(now) >= Date.parse(thisWeek.horizonEndAt);
  const horizon = isOver ? wholeHorizon(addDays(monday, 7), timeZone) : thisWeek;
  const settings = { ...demoSettings, timezone: timeZone, ...horizon };
  return startingWeek({ coreFixedEvents: [], drafts: [], settings, tasks: [] }, now);
}

export function demoWeek() {
  const { coreFixedEvents, drafts, settings, tasks } = createDemoScenario();
  return startingWeek({ coreFixedEvents, drafts, settings, tasks }, Date.parse(settings.horizonStartAt));
}

/**
 * What an AI request says about the time: `now` to the minute, in the week's
 * own time zone. The demo week's dates are fixed, so it says nothing there.
 */
export function currentTimeField(
  settings: Pick<PlanningSettings, "horizonStartAt" | "timezone">,
  now: number,
): { currentTime?: string } {
  if (isDemoWeek(settings)) return {};
  return { currentTime: toZonedIso(Math.floor(now / 60_000) * 60_000, settings.timezone) };
}
