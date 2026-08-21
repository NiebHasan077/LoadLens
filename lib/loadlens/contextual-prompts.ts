import type {
  CourseCoachContext,
  WeeklyCoachContext,
} from "./coach-context.ts";
import type { CoachSessionAction } from "./coach-session.ts";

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

function stringFact(context: WeeklyCoachContext | CourseCoachContext, id: string) {
  const value = fact(context, id);
  return typeof value === "string" ? value : "your busiest day";
}

function stringListFact(context: WeeklyCoachContext | CourseCoachContext, id: string) {
  const value = fact(context, id);
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : [];
}

export function selectWeeklyContextualPrompt(
  context: WeeklyCoachContext,
): ContextualCoachCard {
  const unscheduledMust = numberFact(context, "weekly.unscheduled-must");
  if (unscheduledMust > 0) {
    return {
      id: "weekly-unscheduled-must",
      planner: "weekly",
      tone: "peach",
      sticker: "conflict",
      eyebrow: "Before you commit",
      title: "A must-do item still needs room.",
      body: "The validated plan could not place all required work. Find the blocker before accepting this week.",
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

  const balanceGap = numberFact(context, "weekly.balance-gap");
  const busiestDay = stringFact(context, "weekly.busiest-day");
  if (balanceGap >= 120) {
    return {
      id: "weekly-load-balance",
      planner: "weekly",
      tone: "lavender",
      sticker: "balance",
      eyebrow: "Balance check",
      title: `${busiestDay} is carrying the week.`,
      body: "Your validated flexible-work load is uneven enough to deserve a closer look before the week begins.",
      prompt: `Why is ${busiestDay} my busiest day, and where could I rebalance flexible work?`,
    };
  }

  const breathingRoom = numberFact(context, "weekly.breathing-room");
  if (breathingRoom < 120) {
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
    title: "This week keeps some room to breathe.",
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

  const busiestDay = stringFact(context, "courses.busiest-day");
  return {
    id: "courses-busiest-day",
    planner: "courses",
    tone: "lime",
    sticker: "balance",
    eyebrow: "Semester snapshot",
    title: `${busiestDay} carries the most scheduled time.`,
    body: "There are no overlaps, so the next useful check is whether that day still feels livable.",
    prompt: `Why is ${busiestDay} my busiest day, and how balanced is this course draft?`,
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
