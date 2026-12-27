import { createDemoScenario, demoSettings, isDemoWeek } from "./fixtures.ts";
import type { PlannedWeek, WeeklyPlannerSnapshot } from "./persistence.ts";
import { studyHours, weekOf } from "./planner-week.ts";
import { planAt } from "./replan.ts";
import { withRoutines } from "./routines.ts";
import { roundUpToSlot } from "./scheduling-helpers.ts";
import type { Plan, PlanningSettings, SchedulingInput } from "./types.ts";
import { addDays, localDate, mondayOf, toZonedIso, weekDates } from "./zoned-time.ts";

// The weeks that the Weekly Planner can start with when nothing is saved: the
// current week, which holds no work yet, and the demo week.

/** What a student or the Coach can change in a week, and a plan is made from. */
export type WeekContents = Pick<PlannedWeek, "cancelled" | "coreFixedEvents" | "routineExceptions" | "settings" | "tasks">;

/** A week as the scheduler takes it, with its meals, commutes and study hours. */
export function schedulingInputOf(
  { coreFixedEvents, routineExceptions, settings, tasks }: WeekContents,
): SchedulingInput {
  const week = weekOf(settings);
  return {
    fixedEvents: withRoutines(coreFixedEvents, routineExceptions, week),
    tasks,
    availability: studyHours(week, settings.workRhythm),
    settings,
  };
}

/**
 * A week with these events and tasks, planned by the local scheduler from `now`
 * on. What of the plan in `followed` has started by then stays.
 */
export function planWeek(
  { cancelled = [], coreFixedEvents, routineExceptions, settings, tasks }: WeekContents,
  now: number,
  followed: Plan | null = null,
): PlannedWeek {
  const contents = {
    settings,
    coreFixedEvents,
    ...(cancelled.length > 0 && { cancelled }),
    routineExceptions,
    tasks,
  };
  return {
    ...contents,
    plan: planAt(schedulingInputOf(contents), followed, now),
    acceptedPlan: null,
    planSource: "deterministic",
  };
}

/** A current week with these events and tasks, and the drafts that wait beside it. */
export function startingWeek(
  { drafts, ...contents }: WeekContents & Pick<WeeklyPlannerSnapshot, "drafts">,
  now: number,
): WeeklyPlannerSnapshot {
  return { ...planWeek(contents, now), drafts };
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

/** When the first study hour of the week after this one begins. */
export function startOfNextWeek(settings: PlanningSettings) {
  const { dates: [monday], timeZone } = weekOf(settings);
  return Date.parse(wholeHorizon(addDays(monday, 7), timeZone).horizonStartAt);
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
