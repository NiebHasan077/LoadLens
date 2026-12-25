import type {
  CourseCoachContext,
  WeeklyCoachContext,
} from "./coach-context.ts";
import type { CoachSessionAction } from "./coach-session.ts";
import { minutesOf } from "./scheduling-helpers.ts";
import { addDays, localDate, weekdayIndex } from "./zoned-time.ts";

export type ContextualCoachCard = {
  id: string;
  planner: "weekly" | "courses";
  tone: "lime" | "sun" | "peach" | "lavender";
  sticker: "balance" | "buffer" | "conflict" | "transition" | "lunch";
  eyebrow: string;
  title: string;
  body: string;
  prompt: string;
};

function fact(context: WeeklyCoachContext | CourseCoachContext, id: string) {
  return context.facts.find((candidate) => candidate.id === id)?.value;
}

function numberFact(context: WeeklyCoachContext | CourseCoachContext, id: string) {
  const value = fact(context, id);
  return typeof value === "number" ? value : 0;
}

function stringListFact(context: WeeklyCoachContext | CourseCoachContext, id: string) {
  const value = fact(context, id);
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : [];
}

const listed = new Intl.ListFormat("en-US");

/** A question about why these days are the busiest, without its end. */
function whyBusiest(days: readonly string[]) {
  return days.length === 1
    ? `Why is ${days[0]} my busiest day`
    : `Why are ${listed.format(days)} my busiest days`;
}

/** The local dates of a week under way that are not over, today first, or null before it begins. */
function datesLeft({ currentTime, horizonStartAt, timezone }: WeeklyCoachContext) {
  if (!currentTime || Date.parse(currentTime) <= Date.parse(horizonStartAt)) return null;
  const today = localDate(currentTime, timezone);
  return Array.from({ length: 7 - weekdayIndex(today) }, (_, days) => addDays(today, days));
}

/**
 * How much more flexible work the heaviest day ahead still holds than the
 * lightest full one, so today can only be the heaviest, and its finished work
 * does not count.
 */
function balanceGapAhead({ currentTime = "", items, timezone }: WeeklyCoachContext, dates: string[]) {
  const ahead = items.flatMap((item) =>
    item.kind === "scheduled-block" && Date.parse(item.startAt) >= Date.parse(currentTime) ? [item] : []);
  const minutes = dates.map((date) =>
    minutesOf(ahead.filter((block) => localDate(block.startAt, timezone) === date)));
  return minutes.length > 1 ? Math.max(...minutes) - Math.min(...minutes.slice(1)) : 0;
}

export function selectWeeklyContextualPrompt(
  context: WeeklyCoachContext,
): ContextualCoachCard {
  const dates = datesLeft(context);
  const unscheduledMust = numberFact(context, "weekly.unscheduled-must");
  if (unscheduledMust > 0) {
    return {
      id: "weekly-unscheduled-must",
      planner: "weekly",
      tone: "peach",
      sticker: "conflict",
      eyebrow: "Before you commit",
      title: "A must-do item still needs room.",
      body: "The validated plan could not place all required work. Find the blocker before accepting the plan.",
      prompt: "Which Must-do work is unscheduled, and what is blocking it?",
    };
  }

  const conflicts = numberFact(context, "weekly.conflict-count");
  if (conflicts > 0) {
    return {
      id: "weekly-fixed-conflict",
      planner: "weekly",
      tone: "peach",
      sticker: "conflict",
      eyebrow: "Calendar collision",
      title: "Two fixed commitments compete for time.",
      body: "The Coach can explain the overlap, while official or imported items remain protected.",
      prompt: "Explain my fixed-event conflicts and which items are read-only.",
    };
  }

  const balanceGap = dates
    ? balanceGapAhead(context, dates)
    : numberFact(context, "weekly.balance-gap");
  const busiestDays = stringListFact(context, "weekly.busiest-day");
  if (balanceGap >= 120 && busiestDays.length > 0) {
    return {
      id: "weekly-load-balance",
      planner: "weekly",
      tone: "lavender",
      sticker: "balance",
      eyebrow: "Balance check",
      title: `${listed.format(busiestDays)} ${busiestDays.length === 1 ? "is" : "are"} carrying the ${
        dates ? "rest of the week" : "week"}.`,
      body: `Your validated flexible-work load is uneven enough to deserve a closer look ${dates ? "while you can still move it" : "before the week begins"}.`,
      prompt: `${whyBusiest(busiestDays)}, and where could I rebalance flexible work?`,
    };
  }

  // Two hours for a whole week, and a share of that once some of its days are over.
  const breathingRoom = numberFact(context, "weekly.breathing-room");
  if (breathingRoom < 120 * (dates?.length ?? 7) / 7) {
    return {
      id: "weekly-low-buffer",
      planner: "weekly",
      tone: "sun",
      sticker: "buffer",
      eyebrow: "Small safety margin",
      title: "Your week has little room for surprises.",
      body: "A delay or extra assignment could make this plan harder to recover from.",
      prompt: "Where is my breathing room smallest, and what personal task could I adjust?",
    };
  }

  return {
    id: "weekly-healthy-buffer",
    planner: "weekly",
    tone: "lime",
    sticker: "buffer",
    eyebrow: "A useful cushion",
    title: "Your week keeps some room to breathe.",
    body: "Your validated reserve can absorb ordinary delays without hiding required work.",
    prompt: "Where is my breathing room, and which busy period should I watch?",
  };
}

export function selectCourseContextualPrompt(
  context: CourseCoachContext,
): ContextualCoachCard {
  const conflicts = numberFact(context, "courses.conflict-count");
  if (conflicts > 0) {
    return {
      id: "courses-conflict",
      planner: "courses",
      tone: "peach",
      sticker: "conflict",
      eyebrow: "Draft needs attention",
      title: "Your semester draft has a collision.",
      body: "The Coach can identify the overlap and explain which personal commitment is safe to change.",
      prompt: "Explain my course schedule conflicts and which personal commitments I can change.",
    };
  }

  const lunchDays = stringListFact(context, "courses.lunch-pressure-days");
  if (lunchDays.length > 0) {
    return {
      id: "courses-lunch-pressure",
      planner: "courses",
      tone: "sun",
      sticker: "lunch",
      eyebrow: "Midday check",
      title: "Lunch is getting squeezed.",
      body: "At least one class day has a narrow midday opening. Review it before confirming your sections.",
      prompt: "Which days have lunch pressure, and what personal commitment could I move?",
    };
  }

  const transitions = numberFact(context, "courses.tight-transitions");
  if (transitions > 0) {
    return {
      id: "courses-tight-transitions",
      planner: "courses",
      tone: "lavender",
      sticker: "transition",
      eyebrow: "Between the blocks",
      title: "A few transitions leave little reset time.",
      body: "Back-to-back commitments may look possible on paper while still making the day feel rushed.",
      prompt: "Where are my tight transitions, and which personal commitment could create more space?",
    };
  }

  const busiestDays = stringListFact(context, "courses.busiest-day");
  if (busiestDays.length === 0) {
    return {
      id: "courses-empty",
      planner: "courses",
      tone: "lime",
      sticker: "balance",
      eyebrow: "A blank semester",
      title: "Nothing is scheduled yet.",
      body: "Choose a section or add a weekly task, and LoadLens shows how full each day would be.",
      prompt: "What do you check in a course draft, and what is in mine so far?",
    };
  }
  return {
    id: "courses-busiest-day",
    planner: "courses",
    tone: "lime",
    sticker: "balance",
    eyebrow: "Semester snapshot",
    title: `${listed.format(busiestDays)} ${busiestDays.length === 1 ? "carries" : "carry"} the most scheduled time.`,
    body: `There are no overlaps, so the next useful check is whether ${
      busiestDays.length === 1 ? "that day still feels" : "those days still feel"} livable.`,
    prompt: `${whyBusiest(busiestDays)}, and how balanced is this course draft?`,
  };
}

export function contextualPromptSessionActions(
  prompt: string,
): CoachSessionAction[] {
  return [
    { type: "select-target", target: null },
    { type: "set-draft", draft: prompt },
  ];
}
