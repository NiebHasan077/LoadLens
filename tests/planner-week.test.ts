import assert from "node:assert/strict";
import test from "node:test";
import { PREFERRED_HOURS, studyHours, weekOf, type PlannerWeek } from "../lib/loadlens/planner-week.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import type { FixedEvent } from "../lib/loadlens/types.ts";
import { localDate, localMinuteOfDay, weekDates } from "../lib/loadlens/zoned-time.ts";

const CHICAGO = "America/Chicago";
// Clocks in Chicago fall back on Sunday, November 1, 2026, and spring forward
// on Sunday, March 14, 2027.
const FALL_BACK: PlannerWeek = { dates: weekDates("2026-10-26"), timeZone: CHICAGO };
const SPRING_FORWARD: PlannerWeek = { dates: weekDates("2027-03-08"), timeZone: CHICAGO };

function campusClass(startAt: string, endAt: string): FixedEvent {
  return {
    id: "seminar",
    title: "Seminar",
    startAt,
    endAt,
    category: "class",
    location: "campus",
    source: { kind: "manual", label: "Student entered" },
  };
}

test("a week runs from the Monday of its horizon in its own time zone", () => {
  const demo = { horizonStartAt: "2026-09-14T08:00:00-05:00", timezone: CHICAGO };
  assert.deepEqual(weekOf(demo), { dates: weekDates("2026-09-14"), timeZone: CHICAGO });
  // The same instant is already Tuesday morning in Sydney.
  const evening = { horizonStartAt: "2026-09-14T20:00:00-05:00", timezone: "Australia/Sydney" };
  assert.deepEqual(weekOf(evening).dates, weekDates("2026-09-14"));
  // Monday morning in Auckland is still Sunday in UTC.
  const auckland = { horizonStartAt: "2026-12-21T08:00:00+13:00", timezone: "Pacific/Auckland" };
  assert.deepEqual(weekOf(auckland).dates, weekDates("2026-12-21"));
  // A horizon that starts midweek still belongs to the whole week.
  assert.deepEqual(weekOf({ horizonStartAt: "2026-12-23T10:15:00-06:00", timezone: CHICAGO }).dates, weekDates("2026-12-21"));
});

test("study hours are longer on weekdays than at the weekend", () => {
  const hours = studyHours({ dates: weekDates("2026-09-14"), timeZone: CHICAGO });
  assert.equal(hours.length, 14);
  assert.deepEqual(hours.slice(0, 2), [
    { id: "allowed-2026-09-14", startAt: "2026-09-14T08:00:00-05:00", endAt: "2026-09-14T22:00:00-05:00", preference: "allowed" },
    { id: "preferred-2026-09-14", startAt: "2026-09-14T09:00:00-05:00", endAt: "2026-09-14T20:00:00-05:00", preference: "preferred" },
  ]);
  assert.deepEqual(hours.slice(-2), [
    { id: "allowed-2026-09-20", startAt: "2026-09-20T09:00:00-05:00", endAt: "2026-09-20T21:00:00-05:00", preference: "allowed" },
    { id: "preferred-2026-09-20", startAt: "2026-09-20T09:00:00-05:00", endAt: "2026-09-20T20:00:00-05:00", preference: "preferred" },
  ]);
});

test("the preferred hours take in those of the student's rhythm, and the page names them", () => {
  const week: PlannerWeek = { dates: weekDates("2026-09-14"), timeZone: CHICAGO };
  const preferred = (workRhythm: "early-bird" | "flexible" | "night-owl") => {
    const [monday] = studyHours(week, workRhythm).filter(({ preference }) => preference === "preferred");
    return [monday.startAt, monday.endAt, PREFERRED_HOURS[workRhythm].label];
  };
  assert.deepEqual(preferred("early-bird"), ["2026-09-14T08:00:00-05:00", "2026-09-14T20:00:00-05:00", "8 AM to 8 PM"]);
  assert.deepEqual(preferred("flexible"), ["2026-09-14T09:00:00-05:00", "2026-09-14T20:00:00-05:00", "9 AM to 8 PM"]);
  assert.deepEqual(preferred("night-owl"), ["2026-09-14T09:00:00-05:00", "2026-09-14T22:00:00-05:00", "9 AM to 10 PM"]);
});

for (const [name, week, sunday] of [
  ["fall back", FALL_BACK, { date: "2026-11-01", offset: "-06:00", dayBefore: "-05:00" }],
  ["spring forward", SPRING_FORWARD, { date: "2027-03-14", offset: "-05:00", dayBefore: "-06:00" }],
] as const) {
  test(`in the week that clocks ${name}, study hours and meals keep their local times`, () => {
    const hours = studyHours(week);
    const start = (id: string) => hours.find((window) => window.id === id)?.startAt;
    assert.equal(start(`allowed-${week.dates[5]}`), `${week.dates[5]}T09:00:00${sunday.dayBefore}`);
    assert.equal(start(`allowed-${sunday.date}`), `${sunday.date}T09:00:00${sunday.offset}`);

    const meals = withRoutines([], {}, week);
    const dinners = meals.filter((event) => event.title === "Dinner");
    const lunches = meals.filter((event) => event.title === "Lunch");
    assert.deepEqual(dinners.map((event) => localDate(event.startAt, CHICAGO)), week.dates);
    assert.deepEqual([...new Set(dinners.map((event) => localMinuteOfDay(event.startAt, CHICAGO)))], [18 * 60 + 30]);
    assert.deepEqual(lunches.map((event) => localDate(event.startAt, CHICAGO)), week.dates.slice(0, 5));
    assert.deepEqual([...new Set(lunches.map((event) => localMinuteOfDay(event.startAt, CHICAGO)))], [12 * 60 + 15]);
  });
}

test("routines follow the week's own time zone", () => {
  const week: PlannerWeek = { dates: weekDates("2026-12-21"), timeZone: "Asia/Kolkata" };
  const events = withRoutines([campusClass("2026-12-22T10:00:00+05:30", "2026-12-22T11:00:00+05:30")], {}, week);
  const at = (id: string) => events.find((event) => event.id === id)?.startAt ?? "";
  assert.equal(Date.parse(at("routine-commute-in-2026-12-22-1")), Date.parse("2026-12-22T09:30:00+05:30"));
  assert.equal(Date.parse(at("routine-lunch-2026-12-22")), Date.parse("2026-12-22T12:15:00+05:30"));
  assert.equal(Date.parse(at("routine-dinner-2026-12-22")), Date.parse("2026-12-22T18:30:00+05:30"));
});

test("a campus event brings its commute on its local day, however its time is written", () => {
  // The calendar editor stores times in UTC: Monday at 7 PM in Chicago is
  // already Tuesday in UTC.
  const week: PlannerWeek = { dates: weekDates("2026-09-14"), timeZone: CHICAGO };
  const events = withRoutines([campusClass("2026-09-15T00:00:00.000Z", "2026-09-15T01:00:00.000Z")], {}, week);
  const commutes = events.filter((event) => event.category === "travel").map((event) => event.id);
  assert.deepEqual(commutes, ["routine-commute-in-2026-09-14-1", "routine-commute-out-2026-09-14-1"]);
});

test("a changed or removed routine keeps its exception", () => {
  const week: PlannerWeek = { dates: weekDates("2026-09-14"), timeZone: CHICAGO };
  const lunch = withRoutines([], {}, week).find((event) => event.id === "routine-lunch-2026-09-14");
  assert.ok(lunch);
  const later = { ...lunch, title: "Late lunch" };
  const events = withRoutines([], { [lunch.id]: later, "routine-dinner-2026-09-14": null }, week);
  assert.equal(events.find((event) => event.id === lunch.id)?.title, "Late lunch");
  assert.equal(events.some((event) => event.id === "routine-dinner-2026-09-14"), false);
});
