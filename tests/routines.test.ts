import assert from "node:assert/strict";
import test from "node:test";
import { changeRoutine, withRoutines } from "../lib/loadlens/routines.ts";
import type { FixedEvent } from "../lib/loadlens/types.ts";
import { at, DECEMBER_WEEK, event, WEDNESDAY } from "./helpers/december-week.ts";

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
