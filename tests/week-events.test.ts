import assert from "node:assert/strict";
import test from "node:test";
import { withRoutines } from "../lib/loadlens/routines.ts";
import type { WeekContents } from "../lib/loadlens/starting-week.ts";
import { eventsWithCancelled, withCancelled, withEvent, withoutEvent, withPutBack } from "../lib/loadlens/week-events.ts";
import { at, DECEMBER_WEEK, event, MONDAY, TUESDAY, week, WEDNESDAY } from "./helpers/december-week.ts";

const dentist = event("dentist", at(MONDAY, "10:00"), at(MONDAY, "11:00"));
const choir = event("choir", at(TUESDAY, "18:00"), at(TUESDAY, "19:00"));
const contents: WeekContents = {
  coreFixedEvents: [dentist, choir],
  routineExceptions: { [`routine-dinner-${WEDNESDAY}`]: null },
  settings: week([]).settings,
  tasks: [],
};
const lunch = withRoutines([], {}, DECEMBER_WEEK).find(({ id }) => id === `routine-lunch-${MONDAY}`)!;

test("an event takes the place of the one with its id, or joins the week", () => {
  const later = { ...dentist, startAt: at(MONDAY, "15:00"), endAt: at(MONDAY, "16:00") };
  assert.deepEqual(withEvent(contents, later), { coreFixedEvents: [later, choir] });
  const gym = event("gym", at(WEDNESDAY, "07:00"), at(WEDNESDAY, "08:00"));
  assert.deepEqual(withEvent(contents, gym), { coreFixedEvents: [dentist, choir, gym] });
  assert.deepEqual(withoutEvent(contents, "dentist"), { coreFixedEvents: [choir] });
});

test("a meal changes only in how it differs from the one that LoadLens puts there", () => {
  const { routineExceptions } = contents;
  const later = { ...lunch, startAt: at(MONDAY, "13:00"), endAt: at(MONDAY, "13:30") };
  assert.deepEqual(withEvent(contents, later), { routineExceptions: { ...routineExceptions, [lunch.id]: later } });
  assert.deepEqual(withEvent({ ...contents, routineExceptions: { ...routineExceptions, [lunch.id]: later } }, lunch), { routineExceptions });
  assert.deepEqual(withoutEvent(contents, lunch.id), { routineExceptions: { ...routineExceptions, [lunch.id]: null } });
});

test("what is cancelled leaves the week until it is put back", () => {
  const withoutDentist = withCancelled(contents, "dentist");
  assert.deepEqual(withoutDentist, { cancelled: [dentist], coreFixedEvents: [choir] });
  assert.deepEqual(eventsWithCancelled(withoutDentist), [choir, dentist]);
  const withoutBoth = withCancelled(withoutDentist, "choir");
  assert.deepEqual(withoutBoth, { cancelled: [dentist, choir], coreFixedEvents: [] });
  assert.deepEqual(withPutBack(withoutBoth, "dentist"), { cancelled: [choir], coreFixedEvents: [dentist] });
});
