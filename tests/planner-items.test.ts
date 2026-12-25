import assert from "node:assert/strict";
import test from "node:test";
import { parseHorizon, parseSchedulingInput, timestamp } from "../lib/loadlens/planner-items.ts";
import { at, event, MONDAY, SUNDAY, task, week } from "./helpers/december-week.ts";

const input = week([task("essay", 120)], [event("lab", at(MONDAY, "10:00"), at(MONDAY, "11:00"))]);

test("a time from outside the page has an offset and a day that its month has", () => {
  for (const time of ["2026-12-21T08:00:00-06:00", "2026-12-21T14:00Z", "2028-02-29T08:00:00.000+05:30"]) {
    assert.equal(timestamp(time, "Start"), time);
  }
  for (const time of [
    "soon",
    "2026",
    "2026-12-21",
    "2026-12-21T08:00:00",
    "2026-12-21 08:00:00-06:00",
    "2026-02-29T08:00:00-06:00",
    "2026-11-31T08:00:00-06:00",
    "2026-13-01T08:00:00-06:00",
    "2026-12-21T25:00:00-06:00",
    Date.parse("2026-12-21T14:00:00Z"),
    null,
  ]) {
    assert.throws(() => timestamp(time, "Start"), /^Error: Start is invalid$/, String(time));
  }
});

test("a horizon runs forwards for up to seven days, and keeps only what it knows", () => {
  const { horizonEndAt, horizonStartAt, timezone } = input.settings;
  const horizon = { horizonEndAt, horizonStartAt, timezone };
  assert.deepEqual(parseHorizon({ ...horizon, note: "Friday" }), horizon);
  for (const wrong of [
    timezone,
    null,
    { timezone, horizonStartAt },
    { ...horizon, timezone: 5 },
    { ...horizon, timezone: "x".repeat(81) },
    { ...horizon, horizonStartAt: "soon" },
    { ...horizon, horizonEndAt: horizonStartAt },
    { ...horizon, horizonEndAt: at("2026-12-28", "08:15") },
  ]) {
    assert.throws(() => parseHorizon(wrong), JSON.stringify(wrong));
  }
});

test("a week from outside the page is checked item by item", () => {
  assert.deepEqual(parseSchedulingInput(input), input);
  const [essay] = input.tasks;
  const [lab] = input.fixedEvents;
  const [window] = input.availability;
  for (const wrong of [
    { tasks: undefined },
    { fixedEvents: { ...lab } },
    { settings: { ...input.settings, capacityReservePercent: 100 } },
    { fixedEvents: [{ ...lab, endAt: lab.startAt }] },
    { tasks: [{ ...essay, earliestStartAt: at(SUNDAY, "22:00") }] },
    { tasks: [{ ...essay, estimatedMinutes: Infinity }] },
    { availability: [{ ...window, endAt: "2026-12-21T17:00:00" }] },
    { availability: [window, window] },
    { fixedEvents: [{ ...lab, id: essay.id }] },
  ]) {
    assert.throws(() => parseSchedulingInput({ ...input, ...wrong }), JSON.stringify(wrong));
  }
});
