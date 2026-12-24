import { tooMuchIn, type ImportTarget, type WeekItems } from "./calendar-import.ts";
import { arrayOf, nullable, object, oneOf, string, type Infer } from "./contract.ts";
import { newImportedIds } from "./new-ids.ts";
import { LONGEST_TITLE } from "./planner-items.ts";
import { doubleFinder, isSameWork } from "./same-work.ts";
import type { ImportedTaskDraft } from "./types.ts";
import { addDays, isDate, localDate, weekdayIndex, zonedIso } from "./zoned-time.ts";

// The deadlines of a course syllabus. A model finds them in the text, and the
// code here decides which of them can be deadlines and how far the text itself
// bears each one out. Nothing enters the planner before the student ticks it.

/** The most characters of a syllabus that a model reads at once, which is about 17 full pages. */
export const LONGEST_SYLLABUS = 50_000;
const LONGEST_COURSE = 40;
const LONGEST_QUOTE = 240;
const END_OF_DAY = "23:59";

const SYLLABUS_ANSWER = object({
  course: nullable(
    string(),
    "The course code, such as CHEM 101, or a short course name when there is no code. Null when the text names no course.",
  ),
  deadlines: arrayOf(object({
    title: string("What is due, as the syllabus words it and without the course, such as Problem set 3."),
    kind: oneOf(["work", "exam"], "exam for an exam, a test or a quiz, and work for everything else."),
    date: string("The day it is due or takes place, as YYYY-MM-DD."),
    time: nullable(
      string(),
      "The time of day that the syllabus gives for it, as HH:MM from 00:00 to 23:59, otherwise null.",
    ),
    quote: string("The passage that says so, copied word for word from the syllabus, at most 200 characters."),
  })),
});

export const SYLLABUS_SCHEMA = SYLLABUS_ANSWER.schema;

type Entry = Infer<typeof SYLLABUS_ANSWER>["deadlines"][number];

export type SyllabusDeadline = {
  title: string;
  deadlineAt: string;
  /** What the syllabus says about it, or null when the text holds no such passage. */
  quote: string | null;
  /** Whether that passage states the day, so that the model did not have to work it out. */
  isDayStated: boolean;
};

/** What a syllabus holds for the time from now on. */
export type SyllabusReading = {
  deadlines: SyllabusDeadline[];
  /** How many of its deadlines are over. */
  past: number;
  /** How many of the model's entries were no deadline: without a title, or without a real day in the coming year. */
  unusable: number;
};

/**
 * The words of a text in lower case with one space around each, so that whole
 * words can be looked up in it. No text holds a passage without words, because
 * that gives two spaces in a row.
 */
function wordsOf(text: string) {
  return ` ${text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

function onOneLine(text: string, longest: number) {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > longest ? `${line.slice(0, longest - 1).trimEnd()}…` : line;
}

const WEEKDAYS = [/ mon(day)? /, / tue(s|sday)? /, / wed(s|nesday)? /, / thu(r|rs|rsday)? /, / fri(day)? /, / sat(urday)? /, / sun(day)? /];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/**
 * Whether a passage states a day, as in "Oct 14", "Oct 7 and 14", "14 October"
 * or "10/14". A weekday beside it has to be that day's own, which it is not
 * when the syllabus is from another year.
 */
function states(passage: string, date: string) {
  const [, month, day] = date.split("-").map(Number);
  const name = `${MONTHS[month - 1]}\\p{L}*`;
  const nth = "(?:st|nd|rd|th)?";
  const number = `0?${day}${nth}`;
  const forms = [
    `${name}(?: \\d\\d?${nth}| and)* ${number}`,
    `${number}(?: of)? ${name}`,
    `0?${month} ${number}`,
    `${number} 0?${month}`,
  ];
  const weekdays = WEEKDAYS.map((weekday) => weekday.test(passage));
  return new RegExp(` (?:${forms.join("|")}) `, "u").test(passage)
    && (weekdays[weekdayIndex(date)] || !weekdays.includes(true));
}

/** What the student has to do, with the course in brackets as Canvas writes it. */
function titleOf({ kind, title }: Pick<Entry, "kind" | "title">, course: string) {
  const work = onOneLine(kind === "exam" ? `Study for ${title}` : title, LONGEST_TITLE);
  if (!course || wordsOf(work).includes(wordsOf(course))) return work;
  const tag = ` [${course}]`;
  return onOneLine(work, LONGEST_TITLE - tag.length) + tag;
}

/**
 * The deadlines in a model's answer about a syllabus. An exam is time to study,
 * which ends when the exam starts, or the evening before when no time is given.
 */
export function readSyllabusAnswer(
  answer: unknown,
  syllabus: string,
  { now, timeZone }: { now: number; timeZone: string },
): SyllabusReading {
  const { course, deadlines: entries } = SYLLABUS_ANSWER.check(answer);
  const text = wordsOf(syllabus);
  const tag = onOneLine(course ?? "", LONGEST_COURSE);
  const lastDay = addDays(localDate(now, timeZone), 366);
  const found = new Map<string, SyllabusDeadline>();
  let past = 0;
  let unusable = 0;
  for (const { date, kind, quote, time, title } of entries) {
    const isTime = time === null || /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
    if (!title.trim() || !isDate(date) || !isTime || date > lastDay) {
      unusable += 1;
      continue;
    }
    const lastStudyDay = kind === "exam" && time === null ? addDays(date, -1) : date;
    const deadlineAt = zonedIso(lastStudyDay, time ?? END_OF_DAY, timeZone);
    if (Date.parse(deadlineAt) <= now) {
      past += 1;
      continue;
    }
    const passage = wordsOf(quote);
    const isInText = text.includes(passage);
    const deadline = {
      title: titleOf({ kind, title }, tag),
      deadlineAt,
      quote: isInText ? onOneLine(quote, LONGEST_QUOTE) : null,
      isDayStated: isInText && states(passage, date),
    };
    found.set(`${deadline.title} ${deadlineAt}`, deadline);
  }
  const deadlines = [...found.values()]
    .sort((left, right) => Date.parse(left.deadlineAt) - Date.parse(right.deadlineAt));
  return { deadlines, past, unusable };
}

/** A deadline of a syllabus that the student takes into the planner or leaves out. */
export type SyllabusOffer = SyllabusDeadline & {
  isTaken: boolean;
  /** The title of a deadline in the planner that may be the same one. */
  double: string | null;
};

/**
 * What a syllabus offers the planner, with the ticks to start from, and how
 * many of its deadlines are there already.
 */
export function syllabusOffers(
  deadlines: readonly SyllabusDeadline[],
  { current, otherWeek, settings }: Pick<ImportTarget, "current" | "otherWeek" | "settings">,
): { known: number; offers: SyllabusOffer[] } {
  const work = [...current.drafts, ...current.tasks, ...otherWeek?.tasks ?? []];
  const doubleOf = doubleFinder(work, settings.timezone);
  const offers = deadlines
    .filter((deadline) => !work.some((other) => isSameWork(deadline, other)))
    .map((deadline) => {
      const double = doubleOf(deadline);
      return { ...deadline, double, isTaken: deadline.isDayStated && double === null };
    });
  return { known: deadlines.length - offers.length, offers };
}

/** The drafts with the offers that the student has ticked, which wait for an estimate. */
export function withSyllabus(
  { coreFixedEvents, drafts, tasks }: WeekItems,
  offers: readonly SyllabusOffer[],
  now: number,
): ImportedTaskDraft[] {
  const taken = offers.filter(({ isTaken }) => isTaken);
  const ids = newImportedIds(taken.length, [...coreFixedEvents, ...drafts, ...tasks].map(({ id }) => id), now);
  return [...drafts, ...taken.map(({ deadlineAt, title }, index) => ({
    id: ids[index],
    title,
    deadlineAt,
    source: { kind: "syllabus" as const, label: "Syllabus" },
    confirmationState: "estimate-needed" as const,
  }))];
}

/** Why the offers cannot enter the planner as they are ticked, or null when they can. */
export function problemWithSyllabus(current: WeekItems, offers: readonly SyllabusOffer[], now: number) {
  if (!offers.some(({ isTaken }) => isTaken)) return "Tick what should enter your planner.";
  return tooMuchIn({ ...current, drafts: withSyllabus(current, offers, now) }, current);
}
