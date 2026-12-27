import assert from "node:assert/strict";
import test from "node:test";
import {
  assertCoachStateFingerprint,
  buildCourseCoachContext,
  buildWeeklyCoachContext,
  weeklyCoachItems,
  weeklyStateFingerprint,
} from "../lib/loadlens/coach-context.ts";
import {
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { planAsOf } from "../lib/loadlens/replan.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FixedEvent, FlexibleTask } from "../lib/loadlens/types.ts";
import {
  at,
  DECEMBER_WEEK,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  SUNDAY,
  THURSDAY,
  task,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";

const NOW = Date.parse("2026-12-23T21:07:20Z");

function weeklyState() {
  const scenario = createDemoScenario();
  const plan = buildPlan({
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  });
  return { ...scenario, plan };
}

test("builds a minimized Weekly context with deterministic editability", () => {
  const state = weeklyState();
  const context = buildWeeklyCoachContext(state, NOW);
  assert.equal(context.planner, "weekly");
  assert.equal(context.items.find((item) => item.id === "groceries")?.editable, true);
  assert.equal(context.items.find((item) => item.id === "algo-problem-set")?.editable, false);
  assert.equal(context.items.find((item) => item.id === "ds-mon")?.editable, false);
  assert.equal(context.items.find((item) => item.id === "study-group")?.editable, true);
  assert.ok(context.items.some((item) => item.kind === "scheduled-block"));
  assert.ok(context.facts.some((fact) => fact.id === "weekly.breathing-room"));
  const serialized = JSON.stringify(context);
  assert.doesNotMatch(serialized, /api[_-]?key|ownerId|databaseUrl/i);
});

test("Weekly context fingerprint is stable for order and changes for editable data", () => {
  const state = weeklyState();
  const original = weeklyStateFingerprint(state);
  const reordered = weeklyStateFingerprint({
    ...state,
    fixedEvents: [...state.fixedEvents].reverse(),
    tasks: [...state.tasks].reverse(),
  });
  assert.equal(original, reordered);

  const renamed = weeklyStateFingerprint({
    ...state,
    tasks: state.tasks.map((task) => task.id === "groceries"
      ? { ...task, title: "Weekly groceries" }
      : task),
  });
  assert.notEqual(original, renamed);
  assert.doesNotThrow(() => assertCoachStateFingerprint(original, reordered));
  assert.throws(() => assertCoachStateFingerprint(original, renamed), /stale/i);
});

test("midweek, the Weekly facts cover what is still ahead, and the context says what time it is", () => {
  const input = week([
    task("essay", 120, { earliestStartAt: at(MONDAY, "18:00"), deadlineAt: at(MONDAY, "21:00") }),
    task("lab", 60, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "17:00") }),
  ], [
    event("fair", at(MONDAY, "08:00"), at(MONDAY, "17:00")),
    event("field trip", at(WEDNESDAY, "08:00"), at(WEDNESDAY, "15:30")),
    event("exam", at(THURSDAY, "09:00"), at(THURSDAY, "12:00")),
    event("clash", at(MONDAY, "09:00"), at(MONDAY, "10:00")),
  ]);
  const state = { ...input, plan: buildPlan(input) };
  const factsAt = (now: number) => {
    const { facts } = buildWeeklyCoachContext(state, now);
    return (id: string) => facts.find((fact) => fact.id === id)?.value;
  };

  const before = factsAt(Date.parse(at(MONDAY, "07:30")));
  assert.deepEqual([before("weekly.busiest-day"), before("weekly.busiest-day-minutes")], [["Monday"], 720]);
  assert.deepEqual([before("weekly.conflict-count"), before("weekly.feasibility")], [1, "infeasible"]);
  assert.equal(before("weekly.work-ahead"), undefined);

  // On Wednesday at 3:07 PM the field trip has 15 minutes left to count.
  const context = buildWeeklyCoachContext(state, NOW);
  const now = factsAt(NOW);
  const { metrics } = planAsOf(input, state.plan, NOW);
  assert.equal(context.currentTime, "2026-12-23T15:07:00-06:00");
  assert.deepEqual([now("weekly.busiest-day"), now("weekly.busiest-day-minutes")], [["Thursday"], 180]);
  assert.deepEqual([now("weekly.conflict-count"), now("weekly.feasibility")], [0, "feasible"]);
  assert.equal(now("weekly.breathing-room"), metrics.reservedMinutes);
  assert.ok(metrics.reservedMinutes < state.plan.metrics.reservedMinutes);
  assert.deepEqual([now("weekly.scheduled-minutes"), now("weekly.work-ahead")], [180, 60]);

  // What the week holds, and so whether a proposal is stale, does not depend on the time.
  const later = buildWeeklyCoachContext(state, NOW + 3 * 3_600_000);
  assert.deepEqual(later.items, context.items);
  assert.equal(context.stateFingerprint, weeklyStateFingerprint(state));
  assert.equal(later.stateFingerprint, context.stateFingerprint);
});

/** The facts whose ID ends so, for a week with a fair, a trip to campus, an exam that takes a whole day, and work on two days. */
function factsOfDays(end: RegExp) {
  const input = week([
    task("essay", 120, { earliestStartAt: at(MONDAY, "18:00"), deadlineAt: at(MONDAY, "21:00") }),
    task("lab", 60, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "17:00") }),
  ], withRoutines([
    event("fair", at(MONDAY, "08:00"), at(MONDAY, "17:00")),
    { ...event("field trip", at(WEDNESDAY, "09:00"), at(WEDNESDAY, "15:30")), location: "campus" },
    event("exam", at(THURSDAY, "08:00"), at(THURSDAY, "22:00")),
  ], { [`routine-lunch-${THURSDAY}`]: null, [`routine-dinner-${THURSDAY}`]: null }, DECEMBER_WEEK));
  const state = { ...input, plan: buildPlan(input) };
  return (now: number) => buildWeeklyCoachContext(state, now).facts
    .filter(({ id }) => end.test(id))
    .map(({ id, label, value }) => [id, label, value]);
}

test("the Weekly facts say how busy each day is, by its date, and from today on in a week under way", () => {
  const daysAt = factsOfDays(/^weekly\.[a-z]+day$/);

  // Monday has 14 hours for work. The fair takes 9 of them, dinner half an hour and the essay two.
  // The trip on Wednesday leaves no time for lunch.
  assert.deepEqual(daysAt(Date.parse(at(MONDAY, "07:30"))), [
    ["weekly.monday", "Mon, Dec 21", "11h planned: 9h of events and commutes, 2h of work. 2h 30m still free for work."],
    ["weekly.tuesday", "Tue, Dec 22", "Nothing planned. 13h still free for work."],
    ["weekly.wednesday", "Wed, Dec 23", "7h 30m of events and commutes. 6h still free for work."],
    ["weekly.thursday", "Thu, Dec 24", "14h of events and commutes. No time left for work."],
    ["weekly.friday", "Fri, Dec 25", "1h of work. 12h still free for work."],
    ["weekly.saturday", "Sat, Dec 26", "Nothing planned. 11h 30m still free for work."],
    ["weekly.sunday", "Sun, Dec 27", "Nothing planned. 11h 30m still free for work."],
  ]);
  // On Wednesday at 3:07 PM a quarter hour of the trip is left, and the way home.
  assert.deepEqual(daysAt(NOW).slice(0, 2), [
    ["weekly.wednesday", "Wed, Dec 23, from now on", "45m of events and commutes. 5h 30m still free for work."],
    ["weekly.thursday", "Thu, Dec 24", "14h of events and commutes. No time left for work."],
  ]);
});

test("one fact names the times of each day that are still free for work, which add up to what the day's sum says", () => {
  const freeAt = factsOfDays(/-free$/);
  assert.deepEqual(freeAt(Date.parse(at(MONDAY, "07:30"))), [
    ["weekly.monday-free", "Free for work on Mon, Dec 21", ["5:00 PM to 6:30 PM", "9:00 PM to 10:00 PM"]],
    ["weekly.tuesday-free", "Free for work on Tue, Dec 22", ["8:00 AM to 12:15 PM", "12:45 PM to 6:30 PM", "7:00 PM to 10:00 PM"]],
    ["weekly.wednesday-free", "Free for work on Wed, Dec 23", ["8:00 AM to 8:30 AM", "4:00 PM to 6:30 PM", "7:00 PM to 10:00 PM"]],
    ["weekly.thursday-free", "Free for work on Thu, Dec 24", []],
    ["weekly.friday-free", "Free for work on Fri, Dec 25", [
      "8:00 AM to 12:15 PM", "12:45 PM to 3:00 PM", "4:00 PM to 6:30 PM", "7:00 PM to 10:00 PM",
    ]],
    ["weekly.saturday-free", "Free for work on Sat, Dec 26", ["9:00 AM to 6:30 PM", "7:00 PM to 9:00 PM"]],
    ["weekly.sunday-free", "Free for work on Sun, Dec 27", ["9:00 AM to 6:30 PM", "7:00 PM to 9:00 PM"]],
  ]);
  // The trip on Wednesday lasts until 3:30 PM, and the way home until 4 PM.
  assert.deepEqual(freeAt(NOW)[0], [
    "weekly.wednesday-free", "Free for work on Wed, Dec 23, from now on", ["4:00 PM to 6:30 PM", "7:00 PM to 10:00 PM"],
  ]);
  // At 7:52 PM the next quarter hour is the first that is free.
  assert.deepEqual(freeAt(Date.parse(at(WEDNESDAY, "19:52")))[0][2], ["8:00 PM to 10:00 PM"]);
});

test("one fact lists what each day holds, from today on in a week under way, and leaves the meals out", () => {
  const input = week([
    task("essay", 120, { earliestStartAt: at(MONDAY, "18:00"), deadlineAt: at(MONDAY, "21:00") }),
    task("lab", 60, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "16:00") }),
  ], withRoutines([
    { ...event("field trip", at(WEDNESDAY, "09:00"), at(WEDNESDAY, "15:30")), location: "campus" },
    event("call", at(WEDNESDAY, "20:00"), at(WEDNESDAY, "20:15")),
    event("night shift", at(FRIDAY, "22:00"), at(SATURDAY, "02:00")),
  ], {}, DECEMBER_WEEK));
  const state = { ...input, plan: buildPlan(input) };
  const listsAt = (now: number) => buildWeeklyCoachContext(state, now).facts
    .filter(({ id }) => id.endsWith("-list"))
    .map(({ id, label, value }) => [id, label, value]);

  assert.deepEqual(listsAt(Date.parse(at(MONDAY, "07:30"))), [
    ["weekly.monday-list", "What is on Mon, Dec 21", ["7:00 PM to 9:00 PM: essay"]],
    ["weekly.tuesday-list", "What is on Tue, Dec 22", []],
    ["weekly.wednesday-list", "What is on Wed, Dec 23", [
      "8:30 AM to 9:00 AM: Commute to campus",
      "9:00 AM to 3:30 PM: field trip",
      "3:30 PM to 4:00 PM: Commute home",
      "8:00 PM to 8:15 PM: call",
    ]],
    ["weekly.thursday-list", "What is on Thu, Dec 24", []],
    ["weekly.friday-list", "What is on Fri, Dec 25", ["3:00 PM to 4:00 PM: lab", "10:00 PM to 2:00 AM: night shift"]],
    ["weekly.saturday-list", "What is on Sat, Dec 26", []],
    ["weekly.sunday-list", "What is on Sun, Dec 27", []],
  ]);
  // The trip lasts until 3:30 PM.
  assert.deepEqual(listsAt(NOW)[0], ["weekly.wednesday-list", "What is on Wed, Dec 23, from now on", [
    "9:00 AM to 3:30 PM: field trip",
    "3:30 PM to 4:00 PM: Commute home",
    "8:00 PM to 8:15 PM: call",
  ]]);
});

test("the model reads every time on the student's clock, with the date of each weekday", () => {
  const input = week([
    task("essay", 120, { earliestStartAt: "2026-12-22T00:00:00.000Z", deadlineAt: "2026-12-22T03:00:00.000Z" }),
  ], [event("call", "2026-12-24T01:00:00.000Z", "2026-12-24T01:30:00.000Z")]);
  const state = { ...input, plan: buildPlan(input) };
  const context = buildWeeklyCoachContext(state, Date.parse(at(MONDAY, "07:30")));
  assert.deepEqual(context.items.map((item) => [item.id, ...("startAt" in item
    ? [item.startAt, item.endAt]
    : [item.kind === "flexible-task" && item.earliestStartAt, item.deadlineAt])]), [
    ["call", "2026-12-23T19:00:00-06:00", "2026-12-23T19:30:00-06:00"],
    ["essay", "2026-12-21T18:00:00-06:00", "2026-12-21T21:00:00-06:00"],
    [state.plan.blocks[0].id, "2026-12-21T18:00:00-06:00", "2026-12-21T20:00:00-06:00"],
  ]);
  assert.deepEqual([context.horizonStartAt, context.horizonEndAt], ["2026-12-21T08:00:00-06:00", "2026-12-27T21:00:00-06:00"]);
  assert.deepEqual(context.days.slice(0, 2), [{ name: "Monday", date: MONDAY }, { name: "Tuesday", date: "2026-12-22" }]);
  assert.deepEqual(context.days[6], { name: "Sunday", date: SUNDAY });

  // An open page compares fingerprints of the week as it is saved.
  assert.equal(context.stateFingerprint, weeklyStateFingerprint(state));
  assert.deepEqual(weeklyCoachItems(state).map((item) => "startAt" in item && item.startAt)[0], "2026-12-24T01:00:00.000Z");
});

test("the model is told what of a task the plan has no time for, and whether that can wait", () => {
  const input = week([
    task("report", 240, { earliestStartAt: at(MONDAY, "18:00"), deadlineAt: at(MONDAY, "21:00") }),
    task("thesis", 6_000, { deadlineAt: at("2027-01-29", "17:00"), priority: "could" }),
    task("walk", 60),
  ]);
  const plan = buildPlan(input);
  const { items } = buildWeeklyCoachContext({ ...input, plan }, Date.parse(at(MONDAY, "07:30")));
  const left = (id: string) => plan.unscheduled.find(({ taskId }) => taskId === id)?.remainingMinutes;
  const itemOf = (id: string) => items.find((item) => item.id === id);
  assert.deepEqual(itemOf("report"), {
    ...itemOf("report"), unscheduled: { minutes: left("report"), canWait: false },
  });
  assert.deepEqual(itemOf("thesis"), {
    ...itemOf("thesis"), unscheduled: { minutes: left("thesis"), canWait: true },
  });
  assert.equal("unscheduled" in (itemOf("walk") ?? {}), false);
});

test("each day of a week holds as much as the busiest day says", () => {
  const { facts } = buildWeeklyCoachContext(weeklyState(), NOW);
  const fact = (id: string) => facts.find((candidate) => candidate.id === id)?.value;
  const minutes = fact("weekly.busiest-day-minutes") as number;
  const [name] = fact("weekly.busiest-day") as string[];
  const inWords = `${Math.floor(minutes / 60)}h${minutes % 60 ? ` ${minutes % 60}m` : ""} planned: `;
  assert.ok(String(fact(`weekly.${name.toLowerCase()}`)).startsWith(inWords), `${name}: ${inWords}`);
});

test("the Coach is told the next deadline of the work that is left", () => {
  const essay = task("essay", 120, { deadlineAt: at(MONDAY, "21:00") });
  const lab = task("lab", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at(FRIDAY, "17:00") });
  const thesis = task("thesis", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at("2027-01-08", "17:00") });
  const next = (now: number, ...tasks: FlexibleTask[]) => {
    const input = week(tasks);
    const { facts } = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, now);
    return facts.find((fact) => fact.id === "weekly.next-deadline")?.value;
  };
  const early = Date.parse(at(MONDAY, "07:30"));
  assert.deepEqual(next(early, thesis, lab, essay), ["Mon, Dec 21, 9:00 PM: essay"]);
  assert.deepEqual(next(early, lab, { ...lab, id: "quiz", title: "quiz" }), ["Fri, Dec 25, 5:00 PM: lab", "Fri, Dec 25, 5:00 PM: quiz"]);
  assert.deepEqual(next(early), []);
  // By Wednesday the essay's work has started, and so counts as done.
  assert.deepEqual(next(NOW, thesis, lab, essay), ["Fri, Dec 25, 5:00 PM: lab"]);
  assert.deepEqual(next(NOW, thesis), ["Fri, Jan 8, 2027, 5:00 PM: thesis"]);
  // Once the week is over, its last deadline is no longer the next one, although work is left.
  assert.deepEqual(next(Date.parse(at("2026-12-28", "08:00")), task("marathon", 6_000)), []);
});

test("the Coach is told every deadline that is still ahead, also those that wait for an estimate", () => {
  const input = week([
    task("thesis", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at("2027-01-08", "17:00") }),
    task("lab", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at(FRIDAY, "17:00") }),
    // In UTC this is on the Monday after the week.
    task("review", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at(SUNDAY, "20:00") }),
    task("outline", 60, { deadlineAt: at(THURSDAY, "17:00") }),
    task("essay", 120, { deadlineAt: at(MONDAY, "21:00") }),
  ]);
  const waitingDeadlines = [
    { id: "canvas-1", title: "Project", deadlineAt: at("2027-01-29", "23:59") },
    { id: "canvas-2", title: "Quiz", deadlineAt: at(THURSDAY, "09:00") },
    { id: "canvas-3", title: "Reading", deadlineAt: "2026-12-21T15:00:00.000Z" },
  ];
  const state = { ...input, plan: buildPlan(input), waitingDeadlines };
  const told = (now: number) => {
    const { facts, items } = buildWeeklyCoachContext(state, now);
    return {
      facts: facts.filter(({ id }) => id.endsWith("deadline") || id.endsWith("deadlines"))
        .map(({ label, value }) => [label, value]),
      waiting: items.filter(({ kind }) => kind === "waiting-deadline"),
      verdict: ["weekly.feasibility", "weekly.waiting-count"].map((id) => facts.find((fact) => fact.id === id)?.value),
    };
  };
  const later = ["Fri, Jan 8, 2027, 5:00 PM: thesis", "Fri, Jan 29, 2027, 11:59 PM: Project"];
  const [quiz, reading] = ["Thu, Dec 24, 9:00 AM: Quiz, waits for your estimate", "Mon, Dec 21, 9:00 AM: Reading, waits for your estimate"];
  const [lab, review] = ["Fri, Dec 25, 5:00 PM: lab", "Sun, Dec 27, 8:00 PM: review"];

  const early = told(Date.parse(at(MONDAY, "07:30")));
  assert.deepEqual(early.facts, [
    ["Next deadline", [reading]],
    ["Deadlines until Sun, Dec 27", [
      reading, "Mon, Dec 21, 9:00 PM: essay", quiz, "Thu, Dec 24, 5:00 PM: outline", lab, review,
    ]],
    ["Deadlines after Sun, Dec 27", later],
  ]);
  assert.deepEqual(early.verdict, ["feasible-so-far", 2]);

  // On Wednesday two are over, and the outline's work has started, so it is no longer due.
  const midweek = told(NOW);
  assert.deepEqual(midweek.facts, [
    ["Next deadline", [quiz]],
    ["Deadlines until Sun, Dec 27", [quiz, lab, review]],
    ["Deadlines after Sun, Dec 27", later],
  ]);
  assert.deepEqual(midweek.verdict, ["feasible-so-far", 1]);
  assert.deepEqual(midweek.waiting, [
    { id: "canvas-2", title: "Quiz", kind: "waiting-deadline", editable: false, deadlineAt: "2026-12-24T09:00:00-06:00" },
    { id: "canvas-1", title: "Project", kind: "waiting-deadline", editable: false, deadlineAt: "2027-01-29T23:59:00-06:00" },
  ]);

  // On Friday only the project waits, which is no matter of this week.
  assert.deepEqual(told(Date.parse(at(FRIDAY, "08:00"))).verdict, ["feasible", undefined]);

  // A change to the week does not depend on them, so none of them makes it stale.
  assert.equal(weeklyStateFingerprint(state), weeklyStateFingerprint({ ...state, waitingDeadlines: [] }));
});

test("the busiest day is every day that ties for it, and none in a week that holds only its meals", () => {
  const busiest = (fixedEvents: FixedEvent[], ...tasks: FlexibleTask[]) => {
    const input = week(tasks, withRoutines(fixedEvents, {}, DECEMBER_WEEK));
    const { facts } = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(at(MONDAY, "07:00")));
    return ["weekly.busiest-day", "weekly.busiest-day-minutes"].map((id) => facts.find((fact) => fact.id === id)?.value);
  };
  assert.deepEqual(busiest([]), [[], 0]);
  const shifts = [THURSDAY, MONDAY, FRIDAY].map((date) => event(`shift ${date}`, at(date, "15:00"), at(date, "17:00")));
  assert.deepEqual(busiest(shifts), [["Monday", "Thursday", "Friday"], 120]);
  assert.deepEqual(
    busiest(shifts, task("lab", 60, { earliestStartAt: at(FRIDAY, "09:00"), deadlineAt: at(FRIDAY, "11:00") })),
    [["Friday"], 180],
  );
});

test("the most work on one day names each day that holds it, which need not be the busiest one", () => {
  const evening = (id: string, date: string, minutes: number) =>
    task(id, minutes, { deadlineAt: at(date, "21:00"), earliestStartAt: at(date, "18:00") });
  const fair = event("fair", at(TUESDAY, "08:00"), at(TUESDAY, "17:00"));
  const told = (tasks: FlexibleTask[], now: string) => {
    const input = week(tasks, [fair]);
    const { facts } = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(now));
    return ["weekly.peak-load", "weekly.busiest-day"].map((id) => facts.find((fact) => fact.id === id)?.value);
  };
  const work = [evening("essay", MONDAY, 120), evening("walk", THURSDAY, 60), evening("lab", FRIDAY, 120)];
  assert.deepEqual(told(work, at(MONDAY, "07:00")), [["2h on Monday", "2h on Friday"], ["Tuesday"]]);
  // A day that is over is no longer named, and today still counts with the work that has started.
  assert.deepEqual(told(work, at(TUESDAY, "07:00")), [["2h on Friday"], ["Tuesday"]]);
  assert.deepEqual(told(work, at(FRIDAY, "19:00"))[0], ["2h on Friday"]);
  assert.deepEqual(told([], at(MONDAY, "07:00")), [[], ["Tuesday"]]);
});

test("the Coach reads what puts a week at risk among its issues, and work at less liked hours not", () => {
  const early = task("early", 60, { deadlineAt: at(MONDAY, "09:00") });
  const late = task("late", 120, {
    deadlineAt: at(MONDAY, "10:00"), earliestStartAt: at(MONDAY, "09:00"), priority: "should",
  });
  const facts = (...tasks: Array<typeof early>) => {
    const input = week(tasks);
    const context = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(at(MONDAY, "07:00")));
    return ["weekly.feasibility", "weekly.issue-codes"].map((id) => context.facts.find((fact) => fact.id === id)?.value);
  };
  assert.deepEqual(facts(early), ["feasible", []]);
  assert.deepEqual(facts(early, late), ["at-risk", ["should-work-unscheduled"]]);
});

test("the demo week gives the Coach the same context at any time, without a current time", () => {
  const state = weeklyState();
  const context = buildWeeklyCoachContext(state, NOW);
  assert.deepEqual(context, buildWeeklyCoachContext(state, Date.parse("2026-09-14T06:00:00-05:00")));
  assert.equal("currentTime" in context, false);
  assert.equal(context.facts.some((fact) => fact.id === "weekly.work-ahead"), false);
});

test("builds a Course context with read-only sections and editable commitments", () => {
  const selectedCourses = demoCourseSections.filter((course) =>
    defaultSelectedCourseIds.includes(course.id as (typeof defaultSelectedCourseIds)[number]),
  );
  const context = buildCourseCoachContext({
    selectedCourses,
    commitments: demoWeeklyCommitments,
  });
  assert.equal(context.planner, "courses");
  assert.ok(context.items.filter((item) => item.kind === "course-section").every((item) => !item.editable));
  assert.ok(context.items.filter((item) => item.kind === "weekly-commitment").every((item) => item.editable));
  // Monday and Wednesday hold five hours each.
  assert.deepEqual(
    ["courses.busiest-day", "courses.busiest-day-minutes"].map((id) => context.facts.find((fact) => fact.id === id)?.value),
    [["Monday", "Wednesday"], 300],
  );
  assert.ok(context.facts.some((fact) => fact.id === "courses.conflict-count"));
});

test("the Course facts say how busy each day is, by its name", () => {
  const [course] = demoCourseSections;
  const meetings = [
    { day: 0 as const, startMinute: 540, endMinute: 645 },
    { day: 3 as const, startMinute: 540, endMinute: 600 },
  ];
  const { facts } = buildCourseCoachContext({ selectedCourses: [{ ...course, meetings }], commitments: [] });
  assert.deepEqual(facts.filter(({ id }) => /^courses\.[a-z]+day$/.test(id)).map(({ id, label, value }) => [id, label, value]), [
    ["courses.monday", "Monday", "1h 45m of classes and commitments"],
    ["courses.tuesday", "Tuesday", "Nothing planned"],
    ["courses.wednesday", "Wednesday", "Nothing planned"],
    ["courses.thursday", "Thursday", "1h of classes and commitments"],
    ["courses.friday", "Friday", "Nothing planned"],
  ]);
});

test("one fact lists what each day of a course draft holds, in order", () => {
  const [course] = demoCourseSections;
  const { facts } = buildCourseCoachContext({
    selectedCourses: [{ ...course, meetings: [
      { day: 3, startMinute: 540, endMinute: 600 },
      { day: 0, startMinute: 780, endMinute: 885 },
    ] }],
    commitments: [{ id: "lunch", title: "Lunch", meetings: [{ day: 0, startMinute: 720, endMinute: 750 }], effort: "light" }],
  });
  assert.deepEqual(facts.filter(({ id }) => id.endsWith("-list")).map(({ id, label, value }) => [id, label, value]), [
    ["courses.monday-list", "What is on Monday", ["12:00 PM to 12:30 PM: Lunch", `1:00 PM to 2:45 PM: ${course.title}`]],
    ["courses.tuesday-list", "What is on Tuesday", []],
    ["courses.wednesday-list", "What is on Wednesday", []],
    ["courses.thursday-list", "What is on Thursday", [`9:00 AM to 10:00 AM: ${course.title}`]],
    ["courses.friday-list", "What is on Friday", []],
  ]);
});

test("the page can describe a week of any size, although the Coach reads only so much", () => {
  const input = week([], Array.from({ length: 300 }, (_, index) =>
    event(`event-${index}`, at(MONDAY, "09:00"), at(MONDAY, "09:15"))));
  const context = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, NOW);
  assert.equal(context.items.length, 300);
});
