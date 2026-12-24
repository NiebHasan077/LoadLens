import assert from "node:assert/strict";
import test from "node:test";
import type { WeekItems } from "../lib/loadlens/calendar-import.ts";
import { ContractError } from "../lib/loadlens/contract.ts";
import {
  problemWithSyllabus,
  readSyllabusAnswer,
  syllabusOffers,
  withSyllabus,
  type SyllabusDeadline,
} from "../lib/loadlens/syllabus.ts";
import type { ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { task, week } from "./helpers/december-week.ts";

const timeZone = "America/Chicago";
/** Wednesday, February 10, 2027, at 9:00 AM. */
const now = Date.parse("2027-02-10T09:00:00-06:00");

const SYLLABUS = `CHEM 101: General Chemistry
Spring 2027 · Instructor: Dr. Rivera

Problem set 3 is due Friday, February 12.
Class  Date    Topic   Due
9      Feb 17  Gases   Lab report 1 (5:00 PM)
17     Mar 17  Liquids Lab report 2
Quizzes take place in class on Feb 24, March 10 and 31.
Midterm: March 3, 10:00–10:50 AM
Final exam: 5/6/2027, 2:00 PM
Read chapter 9 by the Friday of week 8.
Project proposal: 1 April
`;

type Entry = { date: string; kind: "work" | "exam"; quote: string; time: string | null; title: string };

function entry(title: string, date: string, quote: string, more: Partial<Entry> = {}): Entry {
  return { title, date, quote, kind: "work", time: null, ...more };
}

function read(deadlines: Entry[], { at = now, course = "CHEM 101" as string | null, text = SYLLABUS } = {}) {
  return readSyllabusAnswer({ course, deadlines }, text, { now: at, timeZone });
}

test("each deadline of a syllabus becomes work for its course, at its local time and in order", () => {
  const { deadlines, past, unusable } = read([
    entry("Final exam", "2027-05-06", "Final exam: 5/6/2027, 2:00 PM", { kind: "exam", time: "14:00" }),
    entry("Lab report 2", "2027-03-17", "17     Mar 17  Liquids Lab report 2"),
    entry("Lab report 1", "2027-02-17", "9      Feb 17  Gases   Lab report 1 (5:00 PM)", { time: "17:00" }),
    entry("Problem set 3", "2027-02-12", "Problem set 3 is due Friday, February 12."),
  ]);
  assert.deepEqual(deadlines, [
    {
      title: "Problem set 3 [CHEM 101]",
      deadlineAt: "2027-02-12T23:59:00-06:00",
      quote: "Problem set 3 is due Friday, February 12.",
      isDayStated: true,
    },
    {
      title: "Lab report 1 [CHEM 101]",
      deadlineAt: "2027-02-17T17:00:00-06:00",
      quote: "9 Feb 17 Gases Lab report 1 (5:00 PM)",
      isDayStated: true,
    },
    {
      title: "Lab report 2 [CHEM 101]",
      // The clocks have changed by then.
      deadlineAt: "2027-03-17T23:59:00-05:00",
      quote: "17 Mar 17 Liquids Lab report 2",
      isDayStated: true,
    },
    {
      title: "Study for Final exam [CHEM 101]",
      deadlineAt: "2027-05-06T14:00:00-05:00",
      quote: "Final exam: 5/6/2027, 2:00 PM",
      isDayStated: true,
    },
  ]);
  assert.deepEqual([past, unusable], [0, 0]);
});

test("the time to study for an exam ends when the exam starts, or the evening before when no time is given", () => {
  const { deadlines } = read([
    entry("Midterm", "2027-03-03", "Midterm: March 3, 10:00–10:50 AM", { kind: "exam", time: "10:00" }),
    entry("Quiz", "2027-02-24", "Quizzes take place in class on Feb 24", { kind: "exam" }),
  ]);
  assert.deepEqual(deadlines.map(({ deadlineAt, isDayStated, title }) => [title, deadlineAt, isDayStated]), [
    ["Study for Quiz [CHEM 101]", "2027-02-23T23:59:00-06:00", true],
    ["Study for Midterm [CHEM 101]", "2027-03-03T10:00:00-06:00", true],
  ]);
});

test("a deadline that is over, or that can be none, is counted and left out", () => {
  const { deadlines, past, unusable } = read([
    entry("Problem set 1", "2027-01-15", ""),
    // It was due at 8:00 AM this morning.
    entry("Problem set 2", "2027-02-10", "", { time: "08:00" }),
    // The evening before today's quiz is over.
    entry("Quiz 1", "2027-02-10", "", { kind: "exam" }),
    entry("Problem set 3", "2027-02-10", "", { time: "17:00" }),
    entry("No such day", "2027-02-30", ""),
    entry("No date", "Friday", ""),
    entry("No time", "2027-02-12", "", { time: "24:00" }),
    entry("  ", "2027-02-12", ""),
    entry("Too far ahead", "2028-02-12", ""),
    entry("In a year", "2028-02-11", ""),
  ]);
  assert.deepEqual(deadlines.map(({ title }) => title), ["Problem set 3 [CHEM 101]", "In a year [CHEM 101]"]);
  assert.equal(past, 3);
  assert.equal(unusable, 5);
});

test("the same deadline named twice is one, and equal titles on other days are not", () => {
  const { deadlines } = read([
    entry("Reading response", "2027-02-12", ""),
    entry("Reading response", "2027-02-19", ""),
    entry("Reading response", "2027-02-12", ""),
  ]);
  assert.deepEqual(deadlines.map(({ deadlineAt }) => deadlineAt.slice(0, 10)), ["2027-02-12", "2027-02-19"]);
});

test("a quote counts only when the syllabus holds those words, whatever separates them", () => {
  const quoteOf = (quote: string, date = "2027-02-12") => read([entry("Work", date, quote)]).deadlines[0];
  assert.equal(quoteOf("problem set 3 is due\n  friday february 12").quote, "problem set 3 is due friday february 12");
  assert.equal(quoteOf("problem set 3 is due\n  friday february 12").isDayStated, true);
  for (const quote of ["", " · ", "Problem set 3 is due on February 12.", "roblem set 3 is due Friday, February 12"]) {
    assert.deepEqual([quoteOf(quote).quote, quoteOf(quote).isDayStated], [null, false], quote);
  }
  const long = `Essay on ${"very ".repeat(60)}long novels, due February 12`;
  const [deadline] = read([entry("Essay", "2027-02-12", long)], { text: long }).deadlines;
  assert.match(deadline.quote ?? "", /^Essay on very .{200,226}…$/);
  assert.equal(deadline.isDayStated, true, "the whole passage counts, also what is not shown of it");
});

test("a day counts as stated only with its month beside its number, and with no other weekday", () => {
  const isStated = (quote: string, date: string) =>
    read([entry("Work", date, quote)], { text: `${SYLLABUS}\n${quote}` }).deadlines[0].isDayStated;
  for (const [quote, date] of [
    ["Quizzes take place in class on Feb 24, March 10 and 31.", "2027-03-31"],
    ["Quizzes take place in class on Feb 24, March 10 and 31.", "2027-03-10"],
    ["Project proposal: 1 April", "2027-04-01"],
    ["Essay on the 2nd of May", "2027-05-02"],
    ["Essay due 05/02", "2027-05-02"],
    ["Essay due 2/5", "2027-05-02"],
    ["Due 2027-05-02", "2027-05-02"],
    ["Fri. Sept. 3rd: essay", "2027-09-03"],
    ["Assigned on Monday, due on Thursday, May 6", "2027-05-06"],
  ]) assert.equal(isStated(quote, date), true, `${quote} | ${date}`);
  for (const [quote, date] of [
    ["Read chapter 9 by the Friday of week 8.", "2027-03-05"],
    // Those numbers are there, but as something else.
    ["Problem set 5 is due on Friday", "2027-03-05"],
    ["Problem set 12, due March 5", "2027-03-12"],
    ["Quizzes take place in class on Feb 24, March 10 and 31.", "2027-02-10"],
    // March 5 was a Thursday the year before.
    ["Thursday, March 5: essay", "2027-03-05"],
  ]) assert.equal(isStated(quote, date), false, `${quote} | ${date}`);
});

test("a title names its course once, and is no longer than a task's may be", () => {
  const titleOf = (title: string, course: string | null, kind: Entry["kind"] = "work") =>
    read([entry(title, "2027-02-12", "", { kind, time: "12:00" })], { course }).deadlines[0].title;
  assert.equal(titleOf("Problem\n set  3", null), "Problem set 3");
  assert.equal(titleOf("Problem set 3", "  "), "Problem set 3");
  assert.equal(titleOf("CHEM-101 problem set 3", "CHEM 101"), "CHEM-101 problem set 3");
  assert.equal(titleOf("Essay", "Introduction to the History of the Modern World"), "Essay [Introduction to the History of the Mode…]");
  const long = titleOf("Essay about ".repeat(20), "HIST 202", "exam");
  assert.equal(long.length, 120);
  assert.match(long, /^Study for Essay about .*… \[HIST 202\]$/);
});

test("an answer in another shape is refused, without repeating what it says", () => {
  for (const answer of [null, { course: null }, { course: 7, deadlines: [] }, { course: null, deadlines: [{ title: "Secret essay" }] }]) {
    assert.throws(
      () => readSyllabusAnswer(answer, SYLLABUS, { now, timeZone }),
      (error) => error instanceof ContractError && !error.message.includes("Secret"),
    );
  }
});

const source = { kind: "calendar", label: "Calendar" } as const;
const { settings } = week([]);

function draft(id: string, title: string, deadlineAt?: string): ImportedTaskDraft {
  return { id, title, deadlineAt, source, confirmationState: "estimate-needed" };
}

/** What a syllabus offers a planner that holds these drafts and tasks. */
function offersOf(deadlines: SyllabusDeadline[], holds: Partial<WeekItems> = {}, nextWeek: WeekItems["tasks"] = []) {
  const current = { coreFixedEvents: [], drafts: [], tasks: [], ...holds };
  return syllabusOffers(deadlines, { current, otherWeek: { settings, tasks: nextWeek }, settings });
}

const { deadlines: FIVE } = read([
  entry("Problem set 3", "2027-02-12", "Problem set 3 is due Friday, February 12."),
  entry("Lab report 1", "2027-02-17", "9 Feb 17 Gases Lab report 1", { time: "17:00" }),
  entry("Chapter 9", "2027-03-05", "Read chapter 9 by the Friday of week 8."),
  entry("Lab report 2", "2027-03-17", "17 Mar 17 Liquids Lab report 2"),
  entry("Project proposal", "2027-04-01", "Project proposal: 1 April"),
]);

test("a syllabus offers what the planner does not hold, with a tick where its text states the day", () => {
  const { known, offers } = offersOf(FIVE, {
    drafts: [
      draft("a", "Problem set 3 [CHEM 101]", "2027-02-13T05:59:00Z"),
      // The same day under another name, other work of the course, and another course's work.
      draft("b", "Lab 1: Gases [CHEM-101-002]", "2027-02-17T23:59:00-06:00"),
      draft("c", "Reading response [CHEM 101]", "2027-03-17T23:59:00-05:00"),
      draft("d", "Lab report 2 [PHYS 201]", "2027-03-17T23:59:00-05:00"),
      draft("e", "Project proposal [CHEM 101]", "2027-04-02T23:59:00-05:00"),
      draft("f", "Project proposal [CHEM 101]"),
    ],
  });
  assert.equal(known, 1);
  assert.deepEqual(offers.map(({ double, isTaken, title }) => [title, isTaken, double]), [
    ["Lab report 1 [CHEM 101]", false, "Lab 1: Gases [CHEM-101-002]"],
    ["Chapter 9 [CHEM 101]", false, null],
    ["Lab report 2 [CHEM 101]", true, null],
    ["Project proposal [CHEM 101]", true, null],
  ]);
});

test("a syllabus knows the tasks of both weeks that the planner holds", () => {
  const thisWeek = task("a", 60, { title: "Problem set 3 [CHEM 101]", deadlineAt: "2027-02-12T23:59:00-06:00" });
  const nextWeek = task("b", 60, { title: "Lab report 1 [CHEM 101]", deadlineAt: "2027-02-17T17:00:00-06:00" });
  const { known, offers } = offersOf(FIVE, { tasks: [thisWeek] }, [nextWeek]);
  assert.equal(known, 2);
  assert.deepEqual(offers.map(({ title }) => title), [
    "Chapter 9 [CHEM 101]", "Lab report 2 [CHEM 101]", "Project proposal [CHEM 101]",
  ]);
});

test("what the student ticks waits for an estimate, and says that it came from a syllabus", () => {
  const there = draft(`imported-${now}`, "Essay");
  const current = {
    coreFixedEvents: [],
    drafts: [there],
    tasks: [task(`imported-${now + 2}`, 60)],
  };
  const syllabus = { kind: "syllabus", label: "Syllabus" };
  assert.deepEqual(withSyllabus(current, offersOf(FIVE.slice(0, 4), current).offers, now), [
    there,
    { id: `imported-${now + 1}`, title: "Problem set 3 [CHEM 101]", deadlineAt: "2027-02-12T23:59:00-06:00", source: syllabus, confirmationState: "estimate-needed" },
    { id: `imported-${now + 3}`, title: "Lab report 1 [CHEM 101]", deadlineAt: "2027-02-17T17:00:00-06:00", source: syllabus, confirmationState: "estimate-needed" },
    { id: `imported-${now + 4}`, title: "Lab report 2 [CHEM 101]", deadlineAt: "2027-03-17T23:59:00-05:00", source: syllabus, confirmationState: "estimate-needed" },
  ]);
});

test("a syllabus enters the planner when something is ticked and the planner has room for it", () => {
  const holding = (count: number) => ({
    coreFixedEvents: [],
    drafts: Array.from({ length: count }, (_, index) => draft(`draft-${index}`, `Reading ${index}`)),
    tasks: [],
  });
  const { offers } = offersOf(FIVE);
  const untaken = offers.map((offer) => ({ ...offer, isTaken: false }));
  assert.equal(problemWithSyllabus(holding(0), untaken, now), "Tick what should enter your planner.");
  assert.equal(offers.filter(({ isTaken }) => isTaken).length, 4);
  assert.equal(problemWithSyllabus(holding(96), offers, now), null);
  assert.match(problemWithSyllabus(holding(97), offers, now) ?? "", /100/);
});
