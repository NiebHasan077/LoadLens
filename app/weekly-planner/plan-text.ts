// Sentences that describe a plan, shared by the planner's calendar, summary,
// review and save cards.

import { dayName, formatDuration, formatTime, formatWeekday } from "@/lib/loadlens/calendar-display";
import { VERDICT_LABELS } from "@/lib/loadlens/labels";
import { waitingMinutes } from "@/lib/loadlens/later-work";
import type { ChangedRepeats } from "@/lib/loadlens/new-week";
import type { BlockMove, MoveEffect, PlanComparison } from "@/lib/loadlens/plan-comparison";
import { PREFERRED_HOURS } from "@/lib/loadlens/planner-week";
import { reserveConsumedMinutes } from "@/lib/loadlens/scheduler";
import type { FixedEvent, Plan, PlanningSettings, WorkRhythm } from "@/lib/loadlens/types";
import type { Verdict } from "@/lib/loadlens/verdict";
import { BUSIER_DAY_MINUTES } from "@/lib/loadlens/wishes";
import { localDate } from "@/lib/loadlens/zoned-time";

export const LOCAL_PLAN_MESSAGE =
  "The local scheduler built this plan. It works without AI and validates every placement. Choose Plan with AI for an AI-generated schedule.";
export const REST_PLAN_MESSAGE =
  `${LOCAL_PLAN_MESSAGE} Work that has started stays where it is and counts as done, so only the rest is planned again. If you did not do all of it, open it in the calendar and say so.`;
const TOO_MUCH_WORK_MESSAGE =
  "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.";
const CLASH_MESSAGE =
  "Change or delete one of the events that overlap, and LoadLens plans the week again.";
export const NOTHING_TO_PLAN_MESSAGE =
  "No work is left that still fits the week, so there is nothing for AI to plan.";
export const REQUEST_DROPPED_MESSAGE =
  "You changed what is on screen before the AI plan was ready, so LoadLens dropped that request. Choose Plan with AI to ask again.";
export const AI_PLAN_TOO_LATE_MESSAGE =
  "Work in your plan has started since you asked for this AI plan, so LoadLens did not use it. Choose Plan with AI to ask again.";
export const BACK_TO_LOCAL_MESSAGE =
  "You are back on the local plan. Choose Plan with AI to see an AI plan again.";
export const PLANNED_AGAIN_MESSAGE =
  "You have started work in the AI plan, so the local scheduler has planned what is left again. Choose Plan with AI to see an AI plan again.";
const KINDS_OF_WISHES = "light or free days, hours without work, and a time of day for a task";
export const WISHES_HINT =
  `LoadLens can plan for ${KINDS_OF_WISHES}, such as “Keep Friday light” or “No work after 8 PM”. Only an AI plan follows your wishes, and it may make your busiest day up to ${formatDuration(BUSIER_DAY_MINUTES)} busier for them. Deadlines and your protected reserve come first.`;

export const FOUND_NO_CLOSER_PLAN_MESSAGE =
  "LoadLens finds no plan that comes closer to your wishes: the work that goes against them has no better time before its deadline. A shorter estimate, a later deadline or one event less can make room.";

/** Says that work which has started does not count as done, or no longer all of it. */
export function notDoneMessage(title: string, minutes: number) {
  return `LoadLens no longer counts ${formatDuration(minutes)} of ${title} as done.`;
}

/** Says that a class or work shift does not take place in the week on screen. */
export function cancelledMessage({ startAt, title }: FixedEvent, timeZone: string, isNextWeek: boolean) {
  const day = dayName(localDate(startAt, timeZone));
  return `${title} on ${day} is canceled ${isNextWeek ? "next" : "this"} week and comes back the week after.`;
}

/**
 * Says that a next week which was planned already has changed with the current one.
 * What the student does to one event brings something in or takes something out,
 * and never both.
 */
export function nextWeekMessage({ added, removed }: ChangedRepeats) {
  const titles = new Intl.ListFormat("en-US").format(added.length > 0 ? added : removed);
  const change = added.length > 0 ? `added ${titles} to` : `took ${titles} out of`;
  return `LoadLens ${change} next week too and planned that week again, because classes and work shifts repeat.`;
}

/** The same for an import, which can do both, after what it has done to the current week. */
export function importedNextWeekMessage({ added, removed }: ChangedRepeats) {
  const change = removed.length === 0
    ? "added the classes and work shifts to next week too"
    : added.length === 0
      ? `took ${new Intl.ListFormat("en-US").format(removed)} out of next week too`
      : "changed the classes and work shifts of next week too";
  return `It ${change} and planned that week again.`;
}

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
    const missing = plan.metrics.unscheduledShouldMinutes;
    const reasons = [
      ...(reserve > 0 ? [`it uses ${formatDuration(reserve)} of your protected reserve`] : []),
      ...(missing > 0 ? [`${formatDuration(missing)} of should-do work cannot fit before its deadline`] : []),
    ];
    return `Required work fits, but ${reasons.join(", and ")}.`;
  }
  return `All must-do and should-do ${work} fits while preserving your protected capacity.`;
}

export function planSummary(plan: Plan) {
  const waiting = waitingMinutes(plan);
  if (waiting === 0) return fitSummary(plan, "work");
  return `${fitSummary(plan, "work that cannot wait")} ${formatDuration(waiting)} can wait until the week after.`;
}

/** What to say of work outside the preferred hours, which fits all the same. */
function hoursNote({ metrics: { softPreferenceViolations: count } }: Plan, workRhythm: WorkRhythm) {
  if (count === 0) return null;
  return `${count} ${count === 1 ? "block is" : "blocks are"} outside ${PREFERRED_HOURS[workRhythm].label}.`;
}

/**
 * The verdict on the week in a word and a sentence, which names the deadlines that the
 * plan leaves out because they have no estimate, and a note on the week's hours.
 */
export function verdictInWords(
  verdict: Verdict,
  plan: Plan,
  { isNextWeek, leftOut, workRhythm }: { isNextWeek: boolean; leftOut: number; workRhythm: WorkRhythm },
) {
  const isOne = leftOut === 1;
  const waiting = `${leftOut} ${isOne ? "deadline" : "deadlines"} ${isNextWeek ? "next" : "this"} week ${isOne ? "waits for your estimate" : "wait for your estimates"}`;
  if (verdict === "not-known-yet") {
    return {
      label: VERDICT_LABELS[verdict],
      sentence: leftOut === 0
        ? "LoadLens says here whether your week is doable, once it knows what you have to do."
        : `${waiting}. LoadLens can answer once it knows how long ${isOne ? "it takes" : "they take"}.`,
      note: null,
      state: null,
    };
  }
  return {
    label: VERDICT_LABELS[verdict],
    sentence: leftOut === 0
      ? planSummary(plan)
      : `${planSummary(plan)} ${waiting} and ${isOne ? "is" : "are"} not counted yet.`,
    note: hoursNote(plan, workRhythm),
    state: plan.feasibility,
  };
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

/** A student's own words, without the punctuation that ends them. */
function quoted(words: string) {
  return `“${words.replace(/[.,;:]+$/, "")}”`;
}

/** What a moved block gains and loses by its other time. */
export function moveReasons(
  { effects, from, wishes }: BlockMove,
  { busiestDays }: PlanComparison,
  { timezone: timeZone, workRhythm }: Pick<PlanningSettings, "timezone" | "workRhythm">,
) {
  if (from === null) return "The local plan divides this work differently.";
  const { label: preferredHours } = PREFERRED_HOURS[workRhythm];
  const reasons: Record<MoveEffect, string> = {
    "off-busiest-day": `Takes work off ${dayName(localDate(from, timeZone))}, ${
      busiestDays.length === 1 ? "the busiest day" : "one of the busiest days"}.`,
    "into-preferred-hours": `Now within ${preferredHours}.`,
    "out-of-preferred-hours": `Now outside ${preferredHours}.`,
    "into-work-rhythm": "Now fits your work rhythm.",
    "out-of-work-rhythm": "No longer fits your work rhythm.",
    sooner: "Comes sooner.",
    later: "Comes later.",
  };
  // Two wishes can come from the same words.
  return [...new Set([
    ...wishes.map(({ isHelped, words }) => `${isHelped ? "Helps with" : "Goes against"} ${quoted(words)}.`),
    ...effects.map((effect) => reasons[effect]),
  ])].join(" ");
}

/**
 * How far an AI plan does what the student has wished for. `written` is what
 * they have written by now, and the plan may be older than that.
 */
export function wishesSummary({ isNearest, wishes }: PlanComparison, plan: Plan, written: string) {
  if ((plan.wishes?.inWords ?? "") !== written.trim()) return "You have changed your wishes since it was made.";
  if (!plan.wishes) return "";
  const count = plan.wishes.read.length;
  if (count === 0) return "The AI found no wish in what you wrote.";
  if (wishes.length === 0) return `LoadLens cannot plan for ${count === 1 ? "your wish" : "any of your wishes"}.`;
  const met = wishes.filter(({ minutes }) => minutes === 0).length;
  const end = isNearest ? ", and LoadLens finds no plan that comes closer." : ".";
  if (count === 1) return `Your wish is ${met === 1 ? "met" : "not fully met"}${end}`;
  if (met === 0) return `None of your ${count} wishes is fully met${end}`;
  if (met === count) return `Your ${count} wishes are met.`;
  return `${met} of your ${count} wishes ${met === 1 ? "is" : "are"} met${end}`;
}

/** The wishes of an AI plan that LoadLens has no measure for, or nothing when there are none. */
export function unplannedWishes({ wishes }: Plan) {
  const others = (wishes?.read ?? []).filter(({ kind }) => kind === "other").map(({ words }) => quoted(words));
  if (others.length === 0) return null;
  const listed = new Intl.ListFormat("en-US", { type: "disjunction" }).format(others);
  return `LoadLens cannot plan for ${listed}. It can plan for ${KINDS_OF_WISHES}.`;
}

type ComparisonRow = {
  label: string;
  /** For a wish: what LoadLens measures of it. */
  reading?: string;
  ai: number | string;
  local: number | string;
};

function wishResult(minutesAgainst: number) {
  return minutesAgainst === 0 ? "Met" : `${formatDuration(minutesAgainst)} against it`;
}

/** The student's wishes and the numbers of an AI plan, beside those of the local plan. */
export function comparisonRows(
  { localPlan, wishes }: PlanComparison,
  plan: Plan,
  workRhythm: WorkRhythm,
): ComparisonRow[] {
  const row = (label: string, valueOf: (plan: Plan) => number | string) =>
    ({ ai: valueOf(plan), label, local: valueOf(localPlan) });
  const usesReserve = [plan, localPlan].some((either) => reserveConsumedMinutes(either) > 0);
  return [
    ...wishes.map(({ localMinutes, minutes, reading, words }) =>
      ({ ai: wishResult(minutes), label: quoted(words), local: wishResult(localMinutes), reading })),
    row(`Blocks outside ${PREFERRED_HOURS[workRhythm].label}`, ({ metrics }) => metrics.softPreferenceViolations),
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
