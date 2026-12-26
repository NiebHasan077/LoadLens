import assert from "node:assert/strict";
import test from "node:test";
import { changeRoutine, missedMeals, withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FixedEvent } from "../lib/loadlens/types.ts";
import { at, DECEMBER_WEEK, event, SATURDAY, week, WEDNESDAY } from "./helpers/december-week.ts";

const LECTURE: FixedEvent = {
  ...event("Lecture", at(WEDNESDAY, "10:00"), at(WEDNESDAY, "11:15")),
  category: "class",
  location: "campus",
};
const RIDE = `routine-commute-in-${WEDNESDAY}-1`;

function ride(events: FixedEvent[], exceptions = {}) {
  return withRoutines(events, exceptions, DECEMBER_WEEK).find((routine) => routine.id === RIDE);
}

test("a routine changed back to its template follows the week's events again", () => {
  const template = ride([LECTURE]) as FixedEvent;
  const earlier = { ...template, startAt: at(WEDNESDAY, "09:00") };
  const changed = changeRoutine({}, earlier, [LECTURE], DECEMBER_WEEK);
  assert.deepEqual(changed, { [RIDE]: earlier });

  // The editor writes the same times with the week's own offset.
  const back = { ...template, startAt: at(WEDNESDAY, "09:30"), endAt: at(WEDNESDAY, "10:00") };
  const others = { [`routine-dinner-${WEDNESDAY}`]: null };
  assert.deepEqual(changeRoutine({ ...others, ...changed }, back, [LECTURE], DECEMBER_WEEK), others);
  const later = { ...LECTURE, startAt: at(WEDNESDAY, "13:00"), endAt: at(WEDNESDAY, "14:15") };
  assert.equal(Date.parse(ride([later], {})?.endAt ?? ""), Date.parse(later.startAt));
});

test("a change keeps the other routines' changes, and any difference from the template counts", () => {
  const template = ride([LECTURE]) as FixedEvent;
  const others = { [`routine-dinner-${WEDNESDAY}`]: null };
  for (const change of [
    { ...template, title: "Bus" },
    { ...template, location: "home" as const },
    { ...template, category: "personal" as const },
    { ...template, endAt: at(WEDNESDAY, "09:45") },
  ]) {
    assert.deepEqual(changeRoutine(others, change, [LECTURE], DECEMBER_WEEK), { ...others, [RIDE]: change });
  }
});

/** The start of a meal on a day with these events, as local time, or null without that meal. */
function mealTime(meal: "lunch" | "dinner", date: string, events: FixedEvent[], exceptions = {}) {
  const found = withRoutines(events, exceptions, DECEMBER_WEEK).find(({ id }) => id === `routine-${meal}-${date}`);
  return found ? localTime(found.startAt) : null;
}

function localTime(instant: string) {
  return new Date(instant).toLocaleTimeString("en-GB", { timeZone: DECEMBER_WEEK.timeZone, hour: "2-digit", minute: "2-digit" });
}

const EVENING_CLASS: FixedEvent = {
  ...event("Studio", at(WEDNESDAY, "18:00"), at(WEDNESDAY, "20:45")),
  category: "class",
  location: "campus",
};

test("a meal moves to the free half hour nearest to its usual time", () => {
  assert.equal(mealTime("dinner", WEDNESDAY, []), "18:30");
  const call = event("Call", at(WEDNESDAY, "18:15"), at(WEDNESDAY, "19:00"));
  assert.equal(mealTime("dinner", WEDNESDAY, [call]), "19:00");
  // With as long to wait as to hurry, it is the earlier one.
  const longer = event("Call", at(WEDNESDAY, "18:00"), at(WEDNESDAY, "19:30"));
  assert.equal(mealTime("dinner", WEDNESDAY, [longer]), "17:30");
  // The ride to an evening class takes the half hour before it.
  assert.equal(mealTime("dinner", WEDNESDAY, [EVENING_CLASS]), "17:00");
  const saturday = event("Match", at(SATURDAY, "16:00"), at(SATURDAY, "20:00"));
  assert.equal(mealTime("dinner", SATURDAY, [saturday]), "20:00");
  const noon = event("Seminar", at(WEDNESDAY, "12:00"), at(WEDNESDAY, "13:30"));
  assert.equal(mealTime("lunch", WEDNESDAY, [noon]), "11:30");
});

test("a day whose events fill the hours of a meal goes without it, and says so", () => {
  const shift = event("Shift", at(WEDNESDAY, "10:00"), at(WEDNESDAY, "22:00"));
  assert.equal(mealTime("lunch", WEDNESDAY, [shift]), null);
  assert.equal(mealTime("dinner", WEDNESDAY, [shift]), null);
  const missed = (events: FixedEvent[], exceptions = {}, from = at(WEDNESDAY, "08:00")) =>
    missedMeals(events, exceptions, DECEMBER_WEEK, Date.parse(from));
  const lunch = { date: WEDNESDAY, title: "Lunch" };
  const dinner = { date: WEDNESDAY, title: "Dinner" };
  assert.deepEqual(missed([shift]), [lunch, dinner]);
  assert.deepEqual(missed([EVENING_CLASS]), []);
  // Once its hours are over, a missed meal is no news.
  assert.deepEqual(missed([shift], {}, at(WEDNESDAY, "13:45")), [lunch, dinner]);
  assert.deepEqual(missed([shift], {}, at(WEDNESDAY, "14:00")), [dinner]);

  // A meal at a time the student chose, or one they deleted, is not missed.
  const id = `routine-dinner-${WEDNESDAY}`;
  const late = { ...event("Dinner", at(WEDNESDAY, "22:15"), at(WEDNESDAY, "22:45")), id };
  const exceptions = { [id]: late, [`routine-lunch-${WEDNESDAY}`]: null };
  assert.equal(mealTime("dinner", WEDNESDAY, [shift], exceptions), "22:15");
  assert.deepEqual(missed([shift], exceptions), []);
});

test("meals never clash with the student's events", () => {
  const events = [
    EVENING_CLASS,
    event("Shift", at(SATURDAY, "09:00"), at(SATURDAY, "21:00")),
    { ...event("Lab", at(DECEMBER_WEEK.dates[3], "11:00"), at(DECEMBER_WEEK.dates[3], "14:30")), location: "campus" as const },
  ];
  const plan = buildPlan(week([], withRoutines(events, {}, DECEMBER_WEEK)));
  assert.deepEqual([plan.feasibility, plan.issues], ["feasible", []]);
});
