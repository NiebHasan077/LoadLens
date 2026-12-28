import { DAY_NAMES, dateAndTimes, formatDayAndTime, meetingTimes } from "./calendar-display.ts";
import type { CoachContext, WeeklyCoachItem } from "./coach-context.ts";
import type { CoachAnswer } from "./coach-contracts.ts";
import { factInWords, type FactInWords } from "./coach-words.ts";
import { groupBy } from "./group-by.ts";
import { unscheduledInWords } from "./later-work.ts";
import { addDays, localDate } from "./zoned-time.ts";

// An answer of the Coach as the student gets it. The model writes one sentence and
// names what it rests on. The numbers, dates and times below it come from LoadLens.

export type CoachGroundedAnswer = CoachAnswer & {
  facts: FactInWords[];
};

type Line = { title: string; text: string };

/** What of an item with a deadline has no time in the plan, and why. */
function notInPlan(item: Extract<WeeklyCoachItem, { deadlineAt: string }>) {
  if (item.kind === "waiting-deadline") return ["Waits for your estimate"];
  return item.unscheduled ? [unscheduledInWords(item.unscheduled.minutes, item.unscheduled.canWait)] : [];
}

/** What the planner knows about when these items take place. What has a time comes first, in order. */
function linesAbout(context: CoachContext, cited: ReadonlySet<string>, now: number): Line[] {
  if (context.planner === "courses") {
    return context.items.filter(({ id }) => cited.has(id))
      .map(({ meetings, title }) => ({ title, text: meetingTimes(meetings) || "No weekly times" }));
  }
  const { items, timezone } = context;
  // The planned work of a task is part of it.
  const takesPlace = items.flatMap((item) => "startAt" in item
    && (cited.has(item.id) || item.kind === "scheduled-block" && cited.has(item.taskId)) ? [item] : [])
    .sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));
  const isDue = items.flatMap((item) => "deadlineAt" in item && cited.has(item.id) ? [item] : []);
  return [
    ...takesPlace.map((item) => ({
      title: item.title,
      text: `${item.kind === "cancelled-event" ? "Canceled: " : ""}${dateAndTimes(item, timezone, now)}`,
    })),
    ...isDue.flatMap((item) => [
      ...notInPlan(item).map((text) => ({ title: item.title, text })),
      { title: item.title, text: `Due ${formatDayAndTime(item.deadlineAt, timezone, now)}` },
    ]),
  ];
}

/** One row for each name, since the times of a class are events of their own. */
function itemRows(context: CoachContext, ids: readonly string[], now: number): FactInWords[] {
  const known = new Set(context.items.map(({ id }) => id));
  if (!ids.every((id) => known.has(id))) throw new Error("Coach answer cites an unknown item");
  const byTitle = groupBy(linesAbout(context, new Set(ids), now), ({ title }) => title);
  return [...byTitle].map(([title, lines]) => ({
    id: `items.${title}`,
    label: title,
    value: [...new Set(lines.map(({ text }) => text))].join("\n"),
  }));
}

function wordsOf(text: string) {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

function pairsOf(words: readonly string[]) {
  return words.slice(1).map((word, index) => `${words[index]} ${word}`);
}

/**
 * Finds the words of a text that it does not have from the names in the planner. From a name it
 * can have two words that stand next to each other there, such as "Homework 3", and a word of
 * letters and numbers, such as "CS3500".
 */
function wordsBeside(names: readonly string[]) {
  const named = new Set(names.map(wordsOf).flatMap((words) =>
    [...pairsOf(words), ...words.filter((word) => /\p{L}/u.test(word) && /\p{N}/u.test(word))]));
  return (text: string) => {
    const words = wordsOf(text);
    const pairs = pairsOf(words);
    return new Set(words.filter((word, index) =>
      !named.has(word) && !named.has(pairs[index - 1]) && !named.has(pairs[index])));
  };
}

const DAYS_FROM_TODAY = { yesterday: -1, today: 0, tonight: 0, tomorrow: 1 };

/**
 * The words that name a day, each with the weekday that it stands for. A word such as
 * "tomorrow" has none when the planner does not hold that day.
 */
function dayWords(context: CoachContext, now: number) {
  const weekdays = DAY_NAMES.map((name) => name.toLowerCase());
  const words = new Map<string, string | undefined>(weekdays.flatMap((day) => [[day, day], [`${day}s`, day]]));
  for (const [word, days] of Object.entries(DAYS_FROM_TODAY)) {
    words.set(word, context.planner === "weekly"
      ? context.days.find(({ date }) => date === addDays(localDate(now, context.timezone), days))?.name.toLowerCase()
      : undefined);
  }
  return words;
}

const FREE_WORDS = new Set([
  "available", "clear", "cleared", "clears", "empty", "free", "freed", "frees", "open", "opened", "opens",
]);

/** Whether a row has all that a day holds or what is free. An item is one part of its day, and says nothing about the rest. */
function tellsFreeTime({ id }: FactInWords) {
  return id === "weekly.breathing-room" || /^(?:weekly|courses)\.[a-z]+day(?:-free|-list)?$/.test(id);
}

/**
 * Whether what a sentence says stands below it: each day that it names, and the day that it calls
 * free. A number of its own never does.
 */
function isShown(sentence: string, context: CoachContext, facts: readonly FactInWords[], now: number) {
  const ownWords = wordsBeside(context.items.flatMap((item) =>
    item.kind === "course-section" ? [item.title, item.code] : [item.title]));
  const below = ownWords(facts.map(({ label, value }) => `${label}\n${value}`).join("\n"));
  const days = dayWords(context, now);
  const showsFreeTime = facts.some(tellsFreeTime);
  return [...ownWords(sentence)].every((word) => {
    if (/\p{N}/u.test(word)) return false;
    if (FREE_WORDS.has(word)) return showsFreeTime;
    if (!days.has(word)) return true;
    const day = days.get(word);
    return day !== undefined && (below.has(day) || below.has(day.slice(0, 3)));
  });
}

/** What stands above the rows in place of a sentence that says more than they do. */
export const PLAIN_SENTENCES: Record<CoachContext["planner"], string> = {
  weekly: "Here is what your week shows.",
  courses: "Here is what your course draft shows.",
};

/**
 * The answer with what it rests on. The rows are right whatever the model wrote, so a sentence
 * with a number, a day or free time that they do not show gives way to a plain one.
 */
export function groundedAnswer(context: CoachContext, answer: CoachAnswer, now: number): CoachGroundedAnswer {
  const known = new Map(context.facts.map((fact) => [fact.id, fact]));
  const cited = answer.citedFactIds.map((id) => {
    const fact = known.get(id);
    if (!fact) throw new Error("Coach answer cites an unknown fact");
    return factInWords(fact);
  });
  const facts = [...cited, ...itemRows(context, answer.citedItemIds, now)];
  const message = isShown(answer.message, context, facts, now) ? answer.message : PLAIN_SENTENCES[context.planner];
  return { ...answer, message, facts };
}
