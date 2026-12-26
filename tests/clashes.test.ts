import assert from "node:assert/strict";
import test from "node:test";
import { clashesOf, interruptionsOf } from "../lib/loadlens/clashes.ts";
import { planAt, restOfWeek } from "../lib/loadlens/replan.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { at, event, MONDAY, task, TUESDAY, week } from "./helpers/december-week.ts";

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

test("an event on top of a block in progress is named, with the time they share", () => {
  const essay = task("essay", 120, { splitting: { allowed: false } });
  const plan = planAt(week([essay]), null, Date.parse(at(MONDAY, "09:50")));
  const [block] = plan.blocks;
  assert.deepEqual([block.startAt, block.endAt].map(Date.parse), [at(MONDAY, "10:00"), at(MONDAY, "12:00")].map(Date.parse));

  const call = event("Call", at(MONDAY, "11:10"), at(MONDAY, "13:00"));
  const lunch = event("Lunch", at(MONDAY, "12:00"), at(MONDAY, "12:30"));
  const meeting = event("Meeting", at(MONDAY, "09:45"), at(MONDAY, "10:45"));
  const input = week([essay], [call, lunch, meeting]);
  const interruptionsAt = (time: string) => {
    const now = Date.parse(at(MONDAY, time));
    return interruptionsOf(restOfWeek(input, plan, now).started, input.fixedEvents, now);
  };
  const [started] = restOfWeek(input, plan, Date.parse(at(MONDAY, "10:20"))).started;
  const onCall = {
    block: started, event: call, startAt: call.startAt, endAt: started.endAt, workEndAt: "2026-12-21T17:00:00.000Z",
  };
  // For a call at 11:10 the work ends at 11 AM, because all work is planned in quarter hours.
  assert.deepEqual(interruptionsAt("10:20"), [
    { block: started, event: meeting, startAt: started.startAt, endAt: meeting.endAt, workEndAt: started.startAt },
    onCall,
  ]);
  assert.deepEqual(interruptionsAt("10:45"), [onCall]);
  // Before the block begins it can still move, and after it ends nothing is left to decide.
  assert.deepEqual([interruptionsAt("09:40"), interruptionsAt("12:00")], [[], []]);
});
