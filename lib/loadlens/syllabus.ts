import { amountOf, tooMuchIn, type ImportTarget, type WeekItems } from "./calendar-import.ts";
import { arrayOf, nullable, object, oneOf, string, type Infer } from "./contract.ts";
import { namesOtherZone, settlesDate, yearsIn } from "./dates-in-text.ts";
import { newImportedIds } from "./new-ids.ts";
import { onOneLine, wordsAsWritten, wordsOf } from "./passages.ts";
import { LONGEST_TITLE } from "./planner-items.ts";
import { doubleFinder, isSameWork } from "./same-work.ts";
import type { ImportedTaskDraft } from "./types.ts";
import {
  addDays,
  isClockTime,
  isDate,
  isTimeZone,
  localDate,
  toZonedIso,
  zoneAbbreviation,
  zonedIso,
} from "./zoned-time.ts";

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
    zone: nullable(
      object({
        words: string("The words that name it, copied word for word from the syllabus, such as ET or Arizona time."),
        name: string("Its IANA name, such as America/New_York for ET."),
      }),
      "The time zone that the syllabus names for this time, or for all of its times, otherwise null.",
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
  /** Whether the text itself settles when it is due, so that nothing rests on the model alone. */
  isSettled: boolean;
  /** The time zone that the syllabus gives the time in, when the student's clocks show another time then. */
  givenIn: string | null;
  /** The day of an exam that has no time in the syllabus. The work for it ends the evening before. */
  examDay: string | null;
};

/** What a syllabus holds for the time from now on. */
export type SyllabusReading = {
  deadlines: SyllabusDeadline[];
  /** How many of its deadlines are over. */
  past: number;
  /** How many of the model's entries were no deadline: without a title, or without a real day in the coming year. */
  unusable: number;
};

/** What the student has to do, with the course in brackets as Canvas writes it. */
function titleOf({ kind, title }: Pick<Entry, "kind" | "title">, course: string) {
  const work = onOneLine(kind === "exam" ? `Study for ${title}` : title, LONGEST_TITLE);
  if (!course || wordsOf(work).includes(wordsOf(course))) return work;
  const tag = ` [${course}]`;
  return onOneLine(work, LONGEST_TITLE - tag.length) + tag;
}

type Reading = { deadline: SyllabusDeadline; entry: Entry };

/**
 * The readings without those that repeat another one: with the same title, and
 * due at the same moment, or on the same day where one of them has no time. The
 * one that the text bears out best stays.
 */
function withoutRepeats(readings: Reading[]) {
  const weightOf = ({ deadline: { isSettled, quote }, entry: { time, zone } }: Reading) =>
    (quote ? 8 : 0) + (isSettled ? 4 : 0) + (time ? 2 : 0) + (zone ? 1 : 0);
  const isRepeat = (one: Reading, other: Reading) =>
    one.deadline.deadlineAt === other.deadline.deadlineAt
    || (one.entry.date === other.entry.date
      && (!one.entry.time || !other.entry.time || one.entry.time === other.entry.time));
  const kept = new Map<string, Reading[]>();
  return [...readings].sort((left, right) => weightOf(right) - weightOf(left)).filter((reading) => {
    const title = wordsOf(reading.deadline.title);
    const sameTitle = kept.get(title) ?? [];
    if (sameTitle.some((other) => isRepeat(reading, other))) return false;
    kept.set(title, [...sameTitle, reading]);
    return true;
  });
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
  const asWritten = wordsAsWritten(syllabus);
  const words = asWritten.toLowerCase();
  const tag = onOneLine(course ?? "", LONGEST_COURSE);
  const today = localDate(now, timeZone);
  const lastDay = addDays(today, 366);
  const calendar = { today, years: yearsIn(syllabus) };
  const zoneName = zoneAbbreviation(now, timeZone);

  function readingOf(entry: Entry): Reading {
    const { date, kind, quote, time, zone } = entry;
    const isEveningBefore = kind === "exam" && time === null;
    const isKnownZone = zone !== null && isTimeZone(zone.name);
    const clock = isKnownZone && !isEveningBefore ? zone.name : timeZone;
    const given = zonedIso(isEveningBefore ? addDays(date, -1) : date, time ?? END_OF_DAY, clock);
    const deadlineAt = toZonedIso(given, timeZone);
    const isOtherTime = given !== deadlineAt;
    const isZoneSettled = zone
      ? isKnownZone && (!isOtherTime || asWritten.includes(wordsAsWritten(zone.words)))
      : !namesOtherZone(quote, zoneName);
    const isInText = words.includes(wordsOf(quote));
    return {
      entry,
      deadline: {
        title: titleOf(entry, tag),
        deadlineAt,
        quote: isInText ? onOneLine(quote, LONGEST_QUOTE) : null,
        isSettled: isInText && isZoneSettled && settlesDate(quote, date, calendar),
        givenIn: isOtherTime ? clock : null,
        examDay: isEveningBefore ? date : null,
      },
    };
  }

  const usable = entries.filter(({ date, time, title }) =>
    title.trim() && isDate(date) && date <= lastDay && (time === null || isClockTime(time)));
  const readings = withoutRepeats(usable.map(readingOf)).map(({ deadline }) => deadline);
  const deadlines = readings
    .filter(({ deadlineAt }) => Date.parse(deadlineAt) > now)
    .sort((left, right) => Date.parse(left.deadlineAt) - Date.parse(right.deadlineAt));
  return {
    deadlines,
    past: readings.length - deadlines.length,
    unusable: entries.length - usable.length,
  };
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
      const { examDay, isSettled, title } = deadline;
      const double = doubleOf(deadline)
        ?? (examDay && doubleOf({ title, deadlineAt: zonedIso(examDay, END_OF_DAY, settings.timezone) }));
      return { ...deadline, double, isTaken: isSettled && double === null };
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

/** Says how much the offers that the student takes have added to the planner. */
export function syllabusMessage(offers: readonly SyllabusOffer[]) {
  return `LoadLens added ${amountOf({ deadlines: offers.filter(({ isTaken }) => isTaken).length })}.`;
}

/** Why the offers cannot enter the planner as they are ticked, or null when they can. */
export function problemWithSyllabus(current: WeekItems, offers: readonly SyllabusOffer[], now: number) {
  if (!offers.some(({ isTaken }) => isTaken)) return "Tick what should enter your planner.";
  return tooMuchIn({ ...current, drafts: withSyllabus(current, offers, now) }, current);
}
