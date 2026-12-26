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

type Entry = {
  date: string;
  kind: "work" | "exam";
  quote: string;
  time: string | null;
  title: string;
  zone: { name: string; words: string } | null;
};

function entry(title: string, date: string, quote: string, more: Partial<Entry> = {}): Entry {
  return { title, date, quote, kind: "work", time: null, zone: null, ...more };
}

function read(
  deadlines: Entry[],
  { at = now, course = "CHEM 101" as string | null, text = SYLLABUS, zone = timeZone } = {},
) {
  return readSyllabusAnswer({ course, deadlines }, text, { now: at, timeZone: zone });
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
      isSettled: true,
      givenIn: null,
      examDay: null,
    },
    {
      title: "Lab report 1 [CHEM 101]",
      deadlineAt: "2027-02-17T17:00:00-06:00",
      quote: "9 Feb 17 Gases Lab report 1 (5:00 PM)",
      isSettled: true,
      givenIn: null,
      examDay: null,
    },
    {
      title: "Lab report 2 [CHEM 101]",
      // The clocks have changed by then.
      deadlineAt: "2027-03-17T23:59:00-05:00",
      quote: "17 Mar 17 Liquids Lab report 2",
      isSettled: true,
      givenIn: null,
      examDay: null,
    },
    {
      title: "Study for Final exam [CHEM 101]",
      deadlineAt: "2027-05-06T14:00:00-05:00",
      quote: "Final exam: 5/6/2027, 2:00 PM",
      isSettled: true,
      givenIn: null,
      examDay: null,
    },
  ]);
  assert.deepEqual([past, unusable], [0, 0]);
});

test("the time to study for an exam ends when the exam starts, or the evening before when no time is given", () => {
  const { deadlines } = read([
    entry("Midterm", "2027-03-03", "Midterm: March 3, 10:00–10:50 AM", { kind: "exam", time: "10:00" }),
    entry("Quiz", "2027-02-24", "Quizzes take place in class on Feb 24", { kind: "exam" }),
  ]);
  assert.deepEqual(deadlines.map(({ deadlineAt, examDay, isSettled, title }) => [title, deadlineAt, examDay, isSettled]), [
    ["Study for Quiz [CHEM 101]", "2027-02-23T23:59:00-06:00", "2027-02-24", true],
    ["Study for Midterm [CHEM 101]", "2027-03-03T10:00:00-06:00", null, true],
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
  const { deadlines, past } = read([
    entry("Reading response", "2027-02-12", ""),
    entry("Reading response", "2027-02-19", ""),
    entry("Reading Response", "2027-02-12", ""),
    entry("Reading response", "2027-02-05", ""),
    entry("Reading response", "2027-02-05", ""),
  ]);
  assert.deepEqual(deadlines.map(({ deadlineAt }) => deadlineAt.slice(0, 10)), ["2027-02-12", "2027-02-19"]);
  assert.equal(past, 1);
});

test("of what a syllabus says twice, the words and the time that bear it out stay, in either order", () => {
  const text = `Spring 2027. All times are ET.
Lab report 1 is due February 17 at 5 PM.
Feb 17 Gases, Lab report 1 due
Section 2 hands in Lab report 1 on February 17 at 6 PM.
Midterm: March 3
Mar 3, 10:00 AM: Midterm`;
  const withTime = entry("Lab report 1", "2027-02-17", "Lab report 1 is due February 17 at 5 PM.", { time: "17:00" });
  const inTable = entry("Lab Report 1", "2027-02-17", "Feb 17 Gases, Lab report 1 due");
  const otherSection = entry("Lab report 1", "2027-02-17", "Section 2 hands in Lab report 1 on February 17 at 6 PM.", { time: "18:00" });
  const misquoted = entry("Lab report 1", "2027-02-17", "Lab report 1 due Feb 17 (see above)", { time: "12:00" });
  const indirect = entry("Lab report 1", "2027-02-17", "Lab report 1", { time: "17:00" });
  const vague = entry("Lab report 1", "2027-02-17", "Lab report 1");
  const inZone = { ...withTime, zone: EASTERN };
  const midterm = entry("Midterm", "2027-03-03", "Midterm: March 3", { kind: "exam" });
  const midtermAtTen = entry("Midterm", "2027-03-03", "Mar 3, 10:00 AM: Midterm", { kind: "exam", time: "10:00" });
  const offered = (entries: Entry[]) => read(entries, { text }).deadlines
    .map(({ deadlineAt, quote }) => [deadlineAt.slice(5, 16), quote]);
  const cases: Array<[Entry[], Array<[string, string | null]>]> = [
    [[withTime, inTable], [["02-17T17:00", withTime.quote]]],
    [[inTable, misquoted], [["02-17T23:59", inTable.quote]]],
    [[inTable, indirect], [["02-17T23:59", inTable.quote]]],
    [[vague, misquoted], [["02-17T23:59", vague.quote]]],
    [[withTime, otherSection, inTable], [["02-17T17:00", withTime.quote], ["02-17T18:00", otherSection.quote]]],
    [[withTime, inZone], [["02-17T16:00", withTime.quote]]],
    // Without its time, the work for an exam ends on the day before.
    [[midterm, midtermAtTen], [["03-03T10:00", midtermAtTen.quote]]],
  ];
  for (const [entries, expected] of cases) {
    assert.deepEqual(offered(entries), expected);
    assert.deepEqual(offered([...entries].reverse()), expected);
  }
  // Two entries that come to the same offer are one, also when their days differ.
  const work = entry("Study for Midterm", "2027-03-02", "");
  assert.deepEqual(offered([midterm, work]), [["03-02T23:59", midterm.quote]]);
});

test("a quote counts only when the syllabus holds those words, whatever separates them", () => {
  const quoteOf = (quote: string, date = "2027-02-12") => read([entry("Work", date, quote)]).deadlines[0];
  assert.equal(quoteOf("problem set 3 is due\n  friday february 12").quote, "problem set 3 is due friday february 12");
  assert.equal(quoteOf("problem set 3 is due\n  friday february 12").isSettled, true);
  for (const quote of ["", " · ", "Problem set 3 is due on February 12.", "roblem set 3 is due Friday, February 12"]) {
    assert.deepEqual([quoteOf(quote).quote, quoteOf(quote).isSettled], [null, false], quote);
  }
  const long = `Essay on ${"very ".repeat(60)}long novels, due February 12`;
  const [deadline] = read([entry("Essay", "2027-02-12", long)], { text: long }).deadlines;
  assert.match(deadline.quote ?? "", /^Essay on very .{200,226}…$/);
  assert.equal(deadline.isSettled, true, "the whole passage counts, also what is not shown of it");
});

test("a passage settles a day only with its month beside its number, and with no other weekday", () => {
  const isSettled = (quote: string, date: string) =>
    read([entry("Work", date, quote)], { text: `${SYLLABUS}\n${quote}` }).deadlines[0].isSettled;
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
    ["实验报告5月6日截止", "2027-05-06"],
    ["レポートは2027年5月6日まで", "2027-05-06"],
    ["과제는 5월 6일까지", "2027-05-06"],
  ]) assert.equal(isSettled(quote, date), true, `${quote} | ${date}`);
  for (const [quote, date] of [
    ["Read chapter 9 by the Friday of week 8.", "2027-03-05"],
    // Those numbers are there, but as something else.
    ["Problem set 5 is due on Friday", "2027-03-05"],
    ["Problem set 12, due March 5", "2027-03-12"],
    ["Quizzes take place in class on Feb 24, March 10 and 31.", "2027-02-10"],
    // March 5 was a Thursday the year before.
    ["Thursday, March 5: essay", "2027-03-05"],
    ["实验报告5月16日截止", "2027-05-06"],
  ]) assert.equal(isSettled(quote, date), false, `${quote} | ${date}`);
});

test("a day without a year means a year that the text names, or else the one that brings it closest to today", () => {
  /** Whether the text settles a day on Saturday, October 10, 2026, or on another one. */
  const isSettled = (quote: string, date: string, term = "", today = "2026-10-10") =>
    read([entry("Work", date, quote)], { at: Date.parse(`${today}T12:00:00-05:00`), text: `${term}\n${quote}` })
      .deadlines[0].isSettled;
  for (const [quote, date, term, today] of [
    ["3 Oct 19 Liquids Problem set 3", "2026-10-19"],
    ["Final project: Jan 20", "2027-01-20"],
    // April is closer in the past, but its 20th is a Tuesday only in the year to come.
    ["Tuesday, April 20: essay", "2027-04-20"],
    ["Essay: April 20", "2027-04-20", "Spring 2027"],
    // The passage says which year, whatever else the text names.
    ["Essay: April 20, 2027", "2027-04-20", "Fall 2026"],
    ["Essay: 4/20/27", "2027-04-20", "Fall 2026"],
    ["Essay due 2027-04-20", "2027-04-20", "Fall 2026"],
    ["论文2027年4月20日截止", "2027-04-20", "Fall 2026"],
    ["Essay: April 20", "2027-04-20", "Academic year 2026/27", "2027-02-10"],
    ["Essay: April 20", "2027-04-20", "Fall 2026 to Spring 2027", "2027-02-10"],
    // The years of books are no years of the course.
    ["Oct 19: response to Smith (2018)", "2026-10-19"],
    ["Oct 19: response to Lee (2025)", "2026-10-19", "Fall 2026"],
    // 2027, which is closer, has no such day.
    ["Essay: February 29", "2028-02-29", "", "2027-03-05"],
  ]) assert.equal(isSettled(quote, date, term, today), true, `${term} ${quote} | ${date}`);
  for (const [quote, date, term, today] of [
    // It was due four weeks ago.
    ["1 Sep 14 Atoms Problem set 1", "2027-09-14"],
    ["1 Sep 14 Atoms Problem set 1", "2027-09-14", "Fall 2026"],
    ["1 Sep 14 Atoms Problem set 1", "2027-09-14", "Academic year 2026-27"],
    // This number is no year.
    ["1 Sep 14 Atoms Problem set 1", "2027-09-14", "CRN 20271"],
    ["Monday, Sep 14: Problem set 1", "2027-09-14"],
    ["Problem set 1: 9/14/26", "2027-09-14", "Fall 2026 to Spring 2027"],
    ["Essay: April 20", "2027-04-20"],
    ["Essay: April 20", "2027-04-20", "Academic year 2026/27"],
    ["Essay: Nov 30", "2027-11-30", "", "2027-01-10"],
    // The syllabus of the year before.
    ["3 Oct 19 Liquids Problem set 3", "2026-10-19", "Fall 2025"],
    ["Problem set 3: 10/19/2024", "2026-10-19"],
    ["Reading of February 29", "2027-02-28"],
  ]) assert.equal(isSettled(quote, date, term, today), false, `${term} ${quote} | ${date}`);
});

const EASTERN = { name: "America/New_York", words: "ET" };

test("a time in another zone becomes the student's own time", () => {
  const text = "All work is due at 11:59 PM ET.\nEssay 1: due February 12 at 11:59 PM ET\nEssay 2: April 9\nMidterm: March 3\n";
  const essay = entry("Essay 1", "2027-02-12", "Essay 1: due February 12 at 11:59 PM ET", { time: "23:59", zone: EASTERN });
  const dueIn = (zone: string, one = essay) => {
    const { deadlines: [{ deadlineAt, givenIn, isSettled }] } = read([one], { text, zone });
    return [deadlineAt, givenIn, isSettled];
  };
  assert.deepEqual(dueIn("America/Chicago"), ["2027-02-12T22:59:00-06:00", "America/New_York", true]);
  assert.deepEqual(dueIn("Asia/Tokyo"), ["2027-02-13T13:59:00+09:00", "America/New_York", true]);
  // These clocks show the same time.
  assert.deepEqual(dueIn("America/Detroit"), ["2027-02-12T23:59:00-05:00", null, true]);
  // The day ends at another time there too. Arizona keeps its clocks in the summer.
  const second = entry("Essay 2", "2027-04-09", "Essay 2: April 9", { zone: EASTERN });
  assert.deepEqual(dueIn("America/Phoenix"), ["2027-02-12T21:59:00-07:00", "America/New_York", true]);
  assert.deepEqual(dueIn("America/Phoenix", second), ["2027-04-09T20:59:00-07:00", "America/New_York", true]);
  // The evening before an exam is the student's own.
  const midterm = entry("Midterm", "2027-03-03", "Midterm: March 3", { kind: "exam", zone: EASTERN });
  assert.deepEqual(dueIn("America/Chicago", midterm), ["2027-03-02T23:59:00-06:00", null, true]);
});

test("a time zone settles nothing when the text does not name it, or when the model overlooked it", () => {
  const settled = (quote: string, zone: Entry["zone"], studentZone = timeZone) => {
    const { deadlines: [{ deadlineAt, givenIn, isSettled }] } = read(
      [entry("Essay", "2027-02-12", quote, { time: "17:00", zone })],
      { text: `Spring 2027, after Smith et al.\n${quote}`, zone: studentZone },
    );
    return [deadlineAt.slice(11, 16), givenIn, isSettled];
  };
  const plain = "Essay: Feb 12, 5:00 PM";
  assert.deepEqual(settled(plain, null), ["17:00", null, true]);
  assert.deepEqual(settled(plain, EASTERN), ["16:00", "America/New_York", false], "et al. is no time zone");
  assert.deepEqual(settled("Essay: Feb 12, 5 PM Arizona time", { name: "America/Phoenix", words: "Arizona time" }), ["18:00", "America/Phoenix", true]);
  assert.deepEqual(settled("Essay: Feb 12, 5:00 PM ET", { name: "Eastern", words: "ET" }), ["17:00", null, false]);
  // A zone with the student's own time changes nothing, so nothing rests on its name.
  assert.deepEqual(settled(plain, { name: "America/Menominee", words: "Central Time" }), ["17:00", null, true]);
  for (const quote of ["Essay: Feb 12, 5:00 PM ET", "Essay: Feb 12, 5 p.m. (EST)", "Essay: Feb 12, 17:00 EDT"]) {
    assert.deepEqual(settled(quote, null), ["17:00", null, false], quote);
    assert.deepEqual(settled(quote, null, "America/New_York"), ["17:00", null, true], quote);
  }
  for (const quote of ["Essay: Feb 12, 5:00 PM AKST", "Essay: Feb 12, 5PM HST", "Essay: Feb 12, 17:00 UTC"]) {
    assert.deepEqual(settled(quote, null), ["17:00", null, false], quote);
  }
  for (const quote of ["Essay: Feb 12, 5:00 PM CT", "Essay on 3 PET scans: Feb 12"]) {
    assert.deepEqual(settled(quote, null), ["17:00", null, true], quote);
  }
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

test("an exam that the planner has on its own day may be the same one, also when the work for it ends the day before", () => {
  const text = "Spring 2027\nMidterm: March 3\nQuiz 2: Mar 10, 9:00 AM\nProblem set 4: March 2";
  const { deadlines } = read([
    entry("Midterm", "2027-03-03", "Midterm: March 3", { kind: "exam" }),
    entry("Quiz 2", "2027-03-10", "Quiz 2: Mar 10, 9:00 AM", { kind: "exam", time: "09:00" }),
    entry("Problem set 4", "2027-03-02", "Problem set 4: March 2"),
  ], { text });
  const { offers } = offersOf(deadlines, {
    drafts: [
      draft("a", "Midterm [CHEM 101]", "2027-03-03T10:00:00-06:00"),
      draft("b", "Quiz 2 [CHEM 101]", "2027-03-10T23:59:00-06:00"),
      draft("c", "Problem set 5 [CHEM 101]", "2027-03-03T23:59:00-06:00"),
    ],
  });
  assert.deepEqual(offers.map(({ double, isTaken, title }) => [title, isTaken, double]), [
    ["Study for Midterm [CHEM 101]", false, "Midterm [CHEM 101]"],
    ["Problem set 4 [CHEM 101]", true, null],
    ["Study for Quiz 2 [CHEM 101]", false, "Quiz 2 [CHEM 101]"],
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
