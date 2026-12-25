import { dayName, formatCalendarHour, formatCalendarMinute } from "./calendar-display.ts";
import { arrayOf, nullable, object, oneOf, string, type Infer } from "./contract.ts";
import { onOneLine, wordsOf } from "./passages.ts";
import type {
  FlexibleTask,
  PartOfDay,
  PlannableWish,
  PlanWishes,
  ScheduledTaskBlock,
  Wish,
} from "./types.ts";
import { isClockTime, isDate, toZonedIso } from "./zoned-time.ts";

// What a student would like of a plan, in their own words. A model reads the
// wishes out of the words, and the code here decides what each of them measures.

/** The most characters that a student can write about a week's plan. */
export const LONGEST_WISHES = 500;
const MOST_WISHES = 20;
const LONGEST_PASSAGE = 120;

/** A light day has room for this much work. */
export const LIGHT_DAY_MINUTES = 60;

/** How much longer the busiest day may get to meet a wish. The owner chose two hours. */
export const BUSIER_DAY_MINUTES = 120;

const MIDNIGHT = 24 * 60;
const PARTS_OF_DAY: Record<PartOfDay, { from: number; to: number }> = {
  morning: { from: 0, to: 12 * 60 },
  afternoon: { from: 12 * 60, to: 17 * 60 },
  evening: { from: 17 * 60, to: MIDNIGHT },
};

const WISH_ENTRY = object({
  words: string("The passage of wishes.inWords that says it, copied word for word."),
  kind: oneOf(
    ["light-day", "free-day", "not-before", "not-after", "task-time", "other"],
    "What the wish is about, as the instructions explain it.",
  ),
  dates: nullable(
    arrayOf(string()),
    "For light-day, free-day, not-before and not-after: the days it is about, as dates from wishes.days, or null for every day.",
  ),
  time: nullable(string(), "For not-before and not-after: the local time as HH:MM, from 00:00 to 23:59."),
  taskId: nullable(string(), "For task-time: the id of the task."),
  partOfDay: nullable(oneOf(["morning", "afternoon", "evening"]), "For task-time."),
});

type WishEntry = Infer<typeof WISH_ENTRY>;

/** The student's wishes in the model's answer, each entry with null where its kind needs nothing. */
export const WISH_ENTRIES = arrayOf(
  WISH_ENTRY,
  "The wishes in wishes.inWords, one entry for each. Empty when wishes is null.",
);

/** The wish of an entry, with only the fields of its kind. Throws when one of those makes no sense. */
function wishOf({ dates, kind, partOfDay, taskId, time, words }: WishEntry, path: string): Wish {
  if (kind === "other") return { words, kind };
  if (kind === "task-time") {
    if (taskId === null) throw new Error(`${path}.taskId must name a task`);
    if (partOfDay === null) throw new Error(`${path}.partOfDay must be morning, afternoon or evening`);
    return { words, kind, taskId, partOfDay };
  }
  if (dates !== null && (dates.length === 0 || !dates.every(isDate))) {
    throw new Error(`${path}.dates must hold days as YYYY-MM-DD, or be null for every day`);
  }
  const days = dates && [...new Set(dates)].sort();
  if (kind === "light-day" || kind === "free-day") return { words, kind, dates: days };
  if (time === null || !isClockTime(time)) {
    throw new Error(`${path}.time must be a local time from 00:00 to 23:59`);
  }
  return { words, kind, dates: days, time };
}

/** What a wish asks for. For one that LoadLens cannot plan for, only its words say that. */
function wishKey(wish: Wish) {
  return JSON.stringify(wish.kind === "other" ? wish : { ...wish, words: null });
}

/**
 * The wishes that a model read out of the student's words, each of them once.
 * Throws, with what to change, when one of them has no passage in the words or
 * no place in the week.
 */
export function readWishes(
  entries: WishEntry[],
  { dates, inWords, taskIds }: { dates: string[]; inWords: string; taskIds: string[] },
): Wish[] {
  if (entries.length > MOST_WISHES) throw new Error(`wishes holds more than ${MOST_WISHES} entries`);
  const said = wordsOf(inWords);
  const wishes = entries.map((entry, index) => {
    const path = `wishes[${index}]`;
    if (!entry.words.trim() || !said.includes(wordsOf(entry.words))) {
      throw new Error(`${path}.words is a passage that is not in wishes.inWords`);
    }
    const wish = wishOf({ ...entry, words: onOneLine(entry.words, LONGEST_PASSAGE) }, path);
    if ("dates" in wish && wish.dates?.some((date) => !dates.includes(date))) {
      throw new Error(`${path}.dates holds a day that is not one of wishes.days`);
    }
    if (wish.kind === "task-time" && !taskIds.includes(wish.taskId)) {
      throw new Error(`${path}.taskId is not the id of a task`);
    }
    return wish;
  });
  const keys = wishes.map(wishKey);
  return wishes.filter((_, index) => keys.indexOf(keys[index]) === index);
}

const NO_FIELDS = { dates: null, time: null, taskId: null, partOfDay: null };

/** The wishes of a saved plan. Throws when LoadLens could not have written them. */
export function parsePlanWishes(value: unknown): PlanWishes {
  const { inWords, read } = (value ?? {}) as { inWords?: unknown; read?: unknown };
  if (typeof inWords !== "string" || !inWords || inWords.length > LONGEST_WISHES) {
    throw new Error("The words of the plan's wishes are invalid");
  }
  if (!Array.isArray(read) || read.length > MOST_WISHES) {
    throw new Error("The plan's wishes are invalid");
  }
  return {
    inWords,
    read: read.map((saved, index) => {
      const path = `wishes[${index}]`;
      const entry = WISH_ENTRY.check({ ...NO_FIELDS, ...saved }, path);
      if (!entry.words || entry.words.length > LONGEST_PASSAGE) {
        throw new Error(`${path}.words is empty or too long`);
      }
      return wishOf(entry, path);
    }),
  };
}

/** Work as a wish sees it: the local day, and from when to when in minutes after midnight. */
export type ClockBlock = { taskId: string; date: string; from: number; to: number };

/** Study hours end before midnight, and clocks change at night, so a block's length is the same on the clock. */
export function onLocalClock(
  blocks: ReadonlyArray<Pick<ScheduledTaskBlock, "endAt" | "startAt" | "taskId">>,
  timeZone: string,
): ClockBlock[] {
  return blocks.map(({ endAt, startAt, taskId }) => {
    const local = toZonedIso(startAt, timeZone);
    const from = minuteOf(local.slice(11, 16));
    return {
      taskId,
      date: local.slice(0, 10),
      from,
      to: from + (Date.parse(endAt) - Date.parse(startAt)) / 60_000,
    };
  });
}

function minuteOf(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

/** How many minutes of a block lie where the wish would rather have none. */
export function unwantedMinutes(wish: Wish, { date, from, taskId, to }: ClockBlock): number {
  const between = (start: number, end: number) => Math.max(0, Math.min(to, end) - Math.max(from, start));
  if (wish.kind === "other") return 0;
  if (wish.kind === "task-time") {
    const wanted = PARTS_OF_DAY[wish.partOfDay];
    return wish.taskId === taskId ? to - from - between(wanted.from, wanted.to) : 0;
  }
  if (wish.dates && !wish.dates.includes(date)) return 0;
  switch (wish.kind) {
    case "light-day":
    case "free-day":
      return to - from;
    case "not-before":
      return between(0, minuteOf(wish.time));
    case "not-after":
      // Midnight is the end of the day here, not its start.
      return between(minuteOf(wish.time) || MIDNIGHT, MIDNIGHT);
  }
}

/** How many minutes of a plan's work go against the wish. None means that the plan meets it. */
export function minutesAgainst(wish: Wish, blocks: readonly ClockBlock[]): number {
  const allowed = wish.kind === "light-day" ? LIGHT_DAY_MINUTES : 0;
  const byDay = new Map<string, number>();
  for (const block of blocks) {
    byDay.set(block.date, (byDay.get(block.date) ?? 0) + unwantedMinutes(wish, block));
  }
  return [...byDay.values()].reduce((total, minutes) => total + Math.max(0, minutes - allowed), 0);
}

type Blocks = Parameters<typeof onLocalClock>[0];

/** How many minutes of a plan go against each wish, beside those of the local plan. */
export function weighWishes<W extends Wish>(
  wishes: readonly W[],
  blocks: Blocks,
  localBlocks: Blocks,
  timeZone: string,
) {
  if (wishes.length === 0) return [];
  const clock = onLocalClock(blocks, timeZone);
  const localClock = onLocalClock(localBlocks, timeZone);
  return wishes.map((wish) => ({
    wish,
    minutes: minutesAgainst(wish, clock),
    localMinutes: minutesAgainst(wish, localClock),
  }));
}

const listed = new Intl.ListFormat("en-US", { type: "conjunction" });

/** What LoadLens measures of a wish, in words for the student. */
export function wishReading(
  wish: PlannableWish,
  tasks: ReadonlyArray<Pick<FlexibleTask, "id" | "title">>,
): string {
  if (wish.kind === "task-time") {
    const { from, to } = PARTS_OF_DAY[wish.partOfDay];
    const title = tasks.find(({ id }) => id === wish.taskId)?.title ?? "This task";
    if (from === 0) return `${title} before ${formatCalendarHour(to / 60)}`;
    if (to === MIDNIGHT) return `${title} after ${formatCalendarHour(from / 60)}`;
    return `${title} between ${formatCalendarHour(from / 60)} and ${formatCalendarHour(to / 60)}`;
  }
  const days = wish.dates && listed.format(wish.dates.map(dayName));
  const onDays = days ? ` on ${days}` : "";
  switch (wish.kind) {
    case "light-day":
      if (!wish.dates) return "At most 1h of work each day";
      return `At most 1h of work${wish.dates.length > 1 ? " each" : ""}${onDays}`;
    case "free-day":
      return days ? `No work${onDays}` : "No work at all";
    case "not-before":
      return `No work before ${formatCalendarMinute(minuteOf(wish.time))}${onDays}`;
    case "not-after":
      return `No work after ${formatCalendarMinute(minuteOf(wish.time))}${onDays}`;
  }
}
