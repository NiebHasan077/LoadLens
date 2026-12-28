import assert from "node:assert/strict";
import test from "node:test";
import { groundedAnswer } from "../lib/loadlens/coach-answer.ts";
import {
  buildCourseCoachContext,
  buildWeeklyCoachContext,
  type CoachContext,
  type WeeklyCoachState,
} from "../lib/loadlens/coach-context.ts";
import { demoCourseSections } from "../lib/loadlens/course-planner.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { SchedulingInput, UnscheduledWork } from "../lib/loadlens/types.ts";
import {
  at,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  THURSDAY,
  task,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";

const NOW = Date.parse(at(MONDAY, "07:30"));

const EXAM = "Database exam";
const STUDY = "Study for the exam";

/** A week with these blocks of work, each given as its task, its day, and its first and last hour. */
function weekWith(
  input: SchedulingInput & Pick<WeeklyCoachState, "waitingDeadlines">,
  work: Array<[taskId: string, date: string, from: string, to: string]> = [],
  unscheduled: UnscheduledWork[] = [],
) {
  const blocks = work.map(([taskId, date, from, to], index) =>
    ({ id: `block-${index + 1}`, taskId, startAt: at(date, from), endAt: at(date, to) }));
  return buildWeeklyCoachContext({ ...input, plan: { ...buildPlan(input), blocks, unscheduled } }, NOW);
}

/** The week of an exam on Thursday, with the study time for it on two days, the later one first in the plan. */
const examWeek = weekWith(
  week([task(STUDY, 240, { deadlineAt: at(WEDNESDAY, "21:00") })], [
    event(EXAM, at(THURSDAY, "09:30"), at(THURSDAY, "10:45")),
  ]),
  [[STUDY, TUESDAY, "19:00", "21:00"], [STUDY, MONDAY, "18:00", "20:00"]],
);

function answer(context: CoachContext, message: string, cited: { facts?: string[]; items?: string[] }, now = NOW) {
  return groundedAnswer(
    context,
    { type: "answer", message, citedFactIds: cited.facts ?? [], citedItemIds: cited.items ?? [] },
    now,
  );
}

/** What stands below an answer about these items: a name, and its lines. */
function shown(context: CoachContext, ...items: string[]) {
  return answer(context, "Here it is.", { items }).facts.map(({ label, value }) => [label, ...value.split("\n")]);
}

test("below an answer stands when the items take place that it is about", () => {
  const [monday, tuesday] = ["Mon, Dec 21, 6:00 PM to 8:00 PM", "Tue, Dec 22, 7:00 PM to 9:00 PM"];
  const due = "Due Wed, Dec 23, 9:00 PM";
  const exam = [EXAM, "Thu, Dec 24, 9:30 AM to 10:45 AM"];
  // A task has all of its work and its deadline, a block of work only itself.
  assert.deepEqual(shown(examWeek, STUDY), [[STUDY, monday, tuesday, due]]);
  assert.deepEqual(shown(examWeek, "block-1"), [[STUDY, tuesday]]);
  assert.deepEqual(shown(examWeek, STUDY, "block-1"), [[STUDY, monday, tuesday, due]]);
  // What comes first stands first, whatever the model named first.
  assert.deepEqual(shown(examWeek, EXAM, "block-1"), [[STUDY, tuesday], exam]);
  assert.deepEqual(shown(examWeek, EXAM), [exam]);
});

test("events with one name stand together, and one that ends on another day says so", () => {
  const context = weekWith(week([], [
    { ...event("class-2", at(WEDNESDAY, "09:00"), at(WEDNESDAY, "09:50")), title: "Algorithms" },
    { ...event("class-1", at(MONDAY, "09:00"), at(MONDAY, "09:50")), title: "Algorithms" },
    event("Night shift", at(FRIDAY, "22:00"), at(SATURDAY, "02:00")),
    event("Party", at(FRIDAY, "20:00"), at(SATURDAY, "00:00")),
  ]));
  assert.deepEqual(shown(context, "class-2", "Night shift", "class-1", "Party"), [
    ["Algorithms", "Mon, Dec 21, 9:00 AM to 9:50 AM", "Wed, Dec 23, 9:00 AM to 9:50 AM"],
    ["Party", "Fri, Dec 25, 8:00 PM to 12:00 AM"],
    ["Night shift", "Fri, Dec 25, 10:00 PM to Sat, Dec 26, 2:00 AM"],
  ]);
});

test("two tasks with one name and one deadline share its line", () => {
  const reading = (id: string) => ({ ...task(id, 60, { deadlineAt: at(TUESDAY, "21:00") }), title: "Reading" });
  const context = weekWith(week([reading("part-1"), reading("part-2")]), [["part-1", MONDAY, "18:00", "19:00"]]);
  assert.deepEqual(shown(context, "part-1", "part-2"), [
    ["Reading", "Mon, Dec 21, 6:00 PM to 7:00 PM", "Due Tue, Dec 22, 9:00 PM"],
  ]);
});

test("a task says what of it has no time, as the planner does, and is last when it has none at all", () => {
  const reason = "no-capacity-before-deadline";
  const context = weekWith(
    week([
      task("Report", 240, { deadlineAt: at(TUESDAY, "21:00") }),
      task("Thesis", 900, { deadlineAt: at("2027-01-29", "17:00"), priority: "could" }),
    ], [event(EXAM, at(THURSDAY, "09:30"), at(THURSDAY, "10:45"))]),
    [["Report", MONDAY, "18:00", "20:00"]],
    [{ taskId: "Report", remainingMinutes: 120, reason }, { taskId: "Thesis", remainingMinutes: 900, reason }],
  );
  assert.deepEqual(shown(context, "Thesis", "Report", EXAM), [
    ["Report", "Mon, Dec 21, 6:00 PM to 8:00 PM", "2h cannot fit before its deadline", "Due Tue, Dec 22, 9:00 PM"],
    [EXAM, "Thu, Dec 24, 9:30 AM to 10:45 AM"],
    ["Thesis", "15h can wait until the week after", "Due Fri, Jan 29, 2027, 5:00 PM"],
  ]);
});

test("a deadline that waits for an estimate says so, and when it is due", () => {
  const context = weekWith({
    ...week([task("Report", 60, { deadlineAt: at(TUESDAY, "21:00") })]),
    waitingDeadlines: [
      { id: "canvas-2", title: "Term paper", deadlineAt: at("2027-01-29", "17:00") },
      { id: "canvas-1", title: "Quiz", deadlineAt: at(THURSDAY, "09:00") },
    ],
  }, [["Report", MONDAY, "18:00", "19:00"]]);
  assert.deepEqual(shown(context, "canvas-2", "canvas-1", "Report"), [
    ["Report", "Mon, Dec 21, 6:00 PM to 7:00 PM", "Due Tue, Dec 22, 9:00 PM"],
    ["Quiz", "Waits for your estimate", "Due Thu, Dec 24, 9:00 AM"],
    ["Term paper", "Waits for your estimate", "Due Fri, Jan 29, 2027, 5:00 PM"],
  ]);
  const lines = answer(context, "The quiz is due on Thursday.", { facts: ["weekly.deadlines"] });
  assert.equal(lines.message, "The quiz is due on Thursday.");
  assert.deepEqual(lines.facts.map(({ label, value }) => [label, ...value.split("\n")]), [
    ["Deadlines until Sun, Dec 27", "Tue, Dec 22, 9:00 PM: Report", "Thu, Dec 24, 9:00 AM: Quiz, waits for your estimate"],
  ]);
});

test("below an answer about a course draft stand the weekly times", () => {
  const [algorithms, databases] = demoCourseSections;
  const context = buildCourseCoachContext({
    selectedCourses: [
      { ...algorithms, meetings: [0, 2].map((day) => ({ day: day as 0 | 2, startMinute: 540, endMinute: 615 })) },
      { ...databases, meetings: [] },
    ],
    commitments: [],
  });
  assert.deepEqual(shown(context, algorithms.id, databases.id), [
    [algorithms.title, "Mon/Wed · 9:00 AM–10:15 AM"],
    [databases.title, "No weekly times"],
  ]);
});

test("a list of a day has a line for each entry, and so have its free times", () => {
  const read = (id: string) => answer(examWeek, "Here it is.", { facts: [id] }).facts[0];
  assert.deepEqual(read("weekly.thursday-list"), {
    id: "weekly.thursday-list", label: "What is on Thu, Dec 24", value: `9:30 AM to 10:45 AM: ${EXAM}`,
  });
  assert.equal(read("weekly.friday-list").value, "Nothing planned");
  assert.deepEqual(read("weekly.thursday-free"), {
    id: "weekly.thursday-free", label: "Free for work on Thu, Dec 24", value: "8:00 AM to 9:30 AM\n10:45 AM to 10:00 PM",
  });
});

test("facts stand before items, and an answer cannot rest on what is not there", () => {
  const { facts } = answer(examWeek, "Here it is.", { facts: ["weekly.conflict-count"], items: [EXAM] });
  assert.deepEqual(facts.map(({ label }) => label), ["Overlaps between events", EXAM]);
  assert.equal(new Set(facts.map(({ id }) => id)).size, 2);
  assert.throws(() => answer(examWeek, "Here it is.", { facts: ["weekly.grades"] }), /unknown fact/);
  assert.throws(() => answer(examWeek, "Here it is.", { items: [EXAM, "Dentist"] }), /unknown item/);
});

test("a sentence of the model stays when all that it says about days and numbers stands below it", () => {
  const context = weekWith(week([
    task("Homework 3: Graphs", 60, { deadlineAt: at(TUESDAY, "21:00") }),
    task("CS3500 reading", 60),
  ], [
    event("Monday study group", at(WEDNESDAY, "18:00"), at(WEDNESDAY, "19:00")),
  ]), [["Homework 3: Graphs", MONDAY, "18:00", "19:00"]]);
  const homework = { items: ["Homework 3: Graphs"] };
  const group = { items: ["Monday study group"] };
  const kept: Array<[string, Parameters<typeof answer>[2]]> = [
    ["You have it in the evening.", homework],
    ["You work on it on Monday, and it is due on Tuesday.", homework],
    ["Homework 3 has its time on Monday evening.", homework],
    ["Your CS3500 reading has no time yet.", { items: ["CS3500 reading"] }],
    ["The Monday study group is on Wednesday.", group],
    ["Monday is your busiest day.", { facts: ["weekly.busiest-day"] }],
    ["Friday is empty.", { facts: ["weekly.friday-list"] }],
    ["You work on it tonight, and it is due tomorrow.", homework],
  ];
  for (const [message, cited] of kept) assert.equal(answer(context, message, cited).message, message);

  const dropped: Array<[string, Parameters<typeof answer>[2]]> = [
    ["You work on it on Wednesday.", homework],
    ["You work on it on Mondays and Fridays.", homework],
    ["You have 2 blocks for it.", homework],
    ["Homework 3 is due at 9 PM.", homework],
    ["3 parts of it are left.", homework],
    ["It is due on Tuesday the ²².", homework],
    ["You meet on Monday.", group],
    ["Friday is your busiest day.", { facts: ["weekly.busiest-day"] }],
    ["You meet tomorrow.", group],
    // The Sunday below is the one of this week, and yesterday was the one before it.
    ["You had nothing yesterday.", { facts: ["weekly.sunday-list"] }],
  ];
  for (const [message, cited] of dropped) {
    const { facts, message: written } = answer(context, message, cited);
    assert.equal(written, "Here is what your week shows.", message);
    assert.equal(facts.length, 1, message);
  }
});

test("a sentence calls a time free only above what that day holds", () => {
  const context = weekWith(week([], [
    event("Choir", at(FRIDAY, "18:00"), at(FRIDAY, "20:00")),
    event("Open house", at(FRIDAY, "14:00"), at(FRIDAY, "15:00")),
  ]));
  const said = (message: string, cited: Parameters<typeof answer>[2]) => answer(context, message, cited).message;
  for (const fact of ["weekly.friday", "weekly.friday-list", "weekly.friday-free"]) {
    assert.equal(said("Friday is free in the morning.", { facts: [fact] }), "Friday is free in the morning.", fact);
  }
  assert.equal(said("Most evenings are still open.", { facts: ["weekly.breathing-room"] }), "Most evenings are still open.");
  // The name of an event says nothing about the time.
  assert.equal(said("The open house is in the afternoon.", { items: ["Open house"] }), "The open house is in the afternoon.");

  // An event shows when it takes place, and not what else the day holds.
  for (const message of [
    "Choir is canceled, so that evening is open.",
    "You are free after it.",
    "That frees your evening.",
    "Your evening is freed.",
    "The rest of the day is clear.",
    "That clears your evening.",
    "Your evening opens up.",
    "The afternoon before it is empty.",
    "You are available until then.",
  ]) assert.equal(said(message, { items: ["Choir"] }), "Here is what your week shows.", message);
  for (const fact of ["weekly.busiest-day", "weekly.deadlines"]) {
    assert.equal(said("The evenings are free.", { facts: [fact] }), "Here is what your week shows.", fact);
  }
});

test("today, tonight and tomorrow are the days on the student's clock", () => {
  const context = weekWith(week([], [
    event("Choir", at(MONDAY, "21:00"), at(MONDAY, "22:00")),
    event("Dentist", at(TUESDAY, "09:00"), at(TUESDAY, "10:00")),
  ]));
  // In UTC, Monday evening in Chicago is Tuesday.
  const isKept = (message: string, item: string) =>
    answer(context, message, { items: [item] }, Date.parse(at(MONDAY, "20:00"))).message === message;
  for (const [day, choir, dentist] of [["today", true, false], ["tonight", true, false], ["tomorrow", false, true]] as const) {
    assert.deepEqual([isKept(`It is ${day}.`, "Choir"), isKept(`It is ${day}.`, "Dentist")], [choir, dentist], day);
  }
});

test("in a course draft too, a sentence says no day that does not stand below it", () => {
  const [course] = demoCourseSections;
  const context = buildCourseCoachContext({
    selectedCourses: [{ ...course, meetings: [{ day: 1, startMinute: 540, endMinute: 615 }, { day: 3, startMinute: 540, endMinute: 615 }] }],
    commitments: [],
  });
  const said = (message: string) => answer(context, message, { items: [course.id] }).message;
  for (const message of [`${course.code} meets on Tuesdays and Thursdays.`, "It meets on Tuesday."]) {
    assert.equal(said(message), message);
  }
  assert.equal(said("It meets on Friday."), "Here is what your course draft shows.");
  assert.equal(said("It meets 2 times."), "Here is what your course draft shows.");
  assert.equal(said("The mornings are free."), "Here is what your course draft shows.");
  const friday = answer(context, "Fridays are free.", { facts: ["courses.friday-list"] });
  assert.equal(friday.message, "Fridays are free.");
  // A course draft has weekdays and no dates.
  assert.equal(said("It meets today."), "Here is what your course draft shows.");
});
