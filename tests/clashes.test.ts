import assert from "node:assert/strict";
import test from "node:test";
import { clashesOf } from "../lib/loadlens/clashes.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { at, event, MONDAY, TUESDAY, week } from "./helpers/december-week.ts";

test("a clash names both events and the time they share", () => {
  const lab = event("Lab", at(MONDAY, "10:00"), at(MONDAY, "12:00"));
  const call = event("Call", at(MONDAY, "11:30"), at(MONDAY, "13:00"));
  const nap = event("Nap", at(MONDAY, "10:30"), at(MONDAY, "11:00"));
  const gym = event("Gym", at(TUESDAY, "10:00"), at(TUESDAY, "12:00"));
  const events = [call, gym, nap, lab];
  const clashes = clashesOf(buildPlan(week([], events)), events);
  assert.deepEqual(clashes, [
    { events: [lab, nap], startAt: nap.startAt, endAt: nap.endAt },
    { events: [lab, call], startAt: call.startAt, endAt: lab.endAt },
  ]);
  // A plan from before an event was deleted still names it.
  assert.deepEqual(clashesOf(buildPlan(week([], events)), [lab]), []);
});
