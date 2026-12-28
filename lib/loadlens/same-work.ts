import { groupBy } from "./group-by.ts";
import { localDate } from "./zoned-time.ts";

// A syllabus, a calendar and the student can each name the same piece of work.

export type KnownWork = { title: string; deadlineAt?: string };

/** Splits a title from the course that Canvas and a syllabus put in brackets after it. */
function partsOf(title: string) {
  const [, work, course] = /^(.*)\[([^\]]+)\]\s*$/.exec(title) ?? [];
  return { work: work ?? title, course: course ?? null };
}

/** A title as a student says it, without that course. */
export function withoutCourse(title: string) {
  return partsOf(title).work.trim() || title;
}

/** A letter or a digit of a script that puts spaces between its words. */
const OF_A_WORD = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}]/u;

/**
 * A text with `instead` wherever it has this name as words of its own, whatever their capital letters.
 * "Available" does not hold "Lab", and "Quiz 12" does not hold "Quiz 1".
 */
export function replaceName(text: string, name: string, instead: string) {
  const [lowerText, lowerName] = [text, name].map((words) => words.toLowerCase());
  let [replaced, end] = ["", 0];
  for (let start = lowerText.indexOf(lowerName); start >= 0; start = lowerText.indexOf(lowerName, start + 1)) {
    const next = start + lowerName.length;
    if (start < end || OF_A_WORD.test(lowerText[start - 1] ?? "") || OF_A_WORD.test(lowerText[next] ?? "")) continue;
    replaced += text.slice(end, start) + instead;
    end = next;
  }
  return replaced + text.slice(end);
}

/** Whether two titles are one name, whatever their capital letters, unless they name different courses. */
export function haveOneName(left: string, right: string) {
  const [mine, theirs] = [left, right].map((title) => partsOf(title.toLowerCase()));
  return mine.work.trim() === theirs.work.trim()
    && (!mine.course || !theirs.course || mine.course === theirs.course);
}

/** Whether two texts share a word that tells one thing from another: a long one or a number. */
function shareAWord(left: string, right: string) {
  const tellingWords = (text: string): string[] => text.toLowerCase().match(/\p{L}{4,}|\p{N}+/gu) ?? [];
  const words = tellingWords(right);
  return tellingWords(left).some((word) => words.includes(word));
}

/** Whether two deadlines are the same one: they have one title and one time. */
export function isSameWork(left: KnownWork, right: KnownWork) {
  return left.title === right.title && Date.parse(left.deadlineAt ?? "") === Date.parse(right.deadlineAt ?? "");
}

/**
 * Finds what may be the same work under another title: work that is due the
 * same day and shares a telling word, unless the two name different courses.
 * It returns the other title, or null.
 */
export function doubleFinder(work: readonly KnownWork[], timeZone: string) {
  const byDay = groupBy(
    work.filter(({ deadlineAt }) => deadlineAt !== undefined),
    ({ deadlineAt }) => localDate(deadlineAt!, timeZone),
  );
  return ({ deadlineAt, title }: { title: string; deadlineAt: string }) => {
    const mine = partsOf(title);
    const double = byDay.get(localDate(deadlineAt, timeZone))?.find((other) => {
      const theirs = partsOf(other.title);
      return shareAWord(mine.work, theirs.work)
        && (!mine.course || !theirs.course || shareAWord(mine.course, theirs.course));
    });
    return double?.title ?? null;
  };
}
