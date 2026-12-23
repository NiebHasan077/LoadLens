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

/** A week with these events and tasks, planned by the local scheduler from `now` on. */
export function startingWeek(
  { coreFixedEvents, drafts, routineExceptions, settings, tasks }: Pick<
    WeeklyPlannerSnapshot,
    "coreFixedEvents" | "drafts" | "routineExceptions" | "settings" | "tasks"
  >,
  now: number,
): WeeklyPlannerSnapshot {
  const week = weekOf(settings);
  return {
    settings,
    coreFixedEvents,
    routineExceptions,
    tasks,
    drafts,
    plan: planAt({
      fixedEvents: withRoutines(coreFixedEvents, routineExceptions, week),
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

/** Whether none of a week's study hours can still be planned at `now`. */
export function hasEnded({ horizonEndAt }: Pick<PlanningSettings, "horizonEndAt">, now: number) {
  return roundUpToSlot(now) >= Date.parse(horizonEndAt);
}

/** The study hours to plan at `now`: the current week's, or the next one's once those are over. */
export function currentHorizon(now: number, timeZone: string) {
  const monday = mondayOf(localDate(now, timeZone));
  const thisWeek = wholeHorizon(monday, timeZone);
  return hasEnded(thisWeek, now) ? wholeHorizon(addDays(monday, 7), timeZone) : thisWeek;
}

/** The current week, without any work yet. */
export function currentWeek(now: number, timeZone: string) {
  const settings = { ...demoSettings, timezone: timeZone, ...currentHorizon(now, timeZone) };
  return startingWeek(
    { coreFixedEvents: [], drafts: [], routineExceptions: {}, settings, tasks: [] },
    now,
  );
}

export function demoWeek() {
  const { coreFixedEvents, drafts, settings, tasks } = createDemoScenario();
  return startingWeek(
    { coreFixedEvents, drafts, routineExceptions: {}, settings, tasks },
    Date.parse(settings.horizonStartAt),
  );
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
