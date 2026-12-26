import assert from "node:assert/strict";
import test from "node:test";
import {
  emptyEventDraft,
  eventMinutes,
  eventsFromDraft,
  placeOf,
  type EventDraft,
} from "../lib/loadlens/event-form.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { DECEMBER_WEEK, FRIDAY, MONDAY, SATURDAY, SUNDAY, WEDNESDAY } from "./helpers/december-week.ts";

const NOW = 1_800_000_000_000;

const chemistry: EventDraft = {
  ...emptyEventDraft,
  title: " Chemistry 101 ",
  dates: [MONDAY, WEDNESDAY, FRIDAY],
  startTime: "10:00",
  endTime: "10:50",
};

function added(changes: Partial<EventDraft> = {}, takenIds: string[] = [], week = DECEMBER_WEEK) {
  const result = eventsFromDraft({ ...chemistry, ...changes }, week, takenIds, NOW);
  assert.ok("events" in result, `the form refused the event: ${JSON.stringify(result)}`);
  return result.events;
}

function problem(changes: Partial<EventDraft>, week = DECEMBER_WEEK) {
  const result = eventsFromDraft({ ...chemistry, ...changes }, week, [], NOW);
  assert.ok("problem" in result, "the form accepted the event");
  return result.problem;
}

test("a class on three days becomes one event a day, at the entered times on that day", () => {
  const events = added();
  assert.deepEqual(events.map(({ startAt, endAt }) => [startAt, endAt]), [
    ["2026-12-21T10:00:00-06:00", "2026-12-21T10:50:00-06:00"],
    ["2026-12-23T10:00:00-06:00", "2026-12-23T10:50:00-06:00"],
    ["2026-12-25T10:00:00-06:00", "2026-12-25T10:50:00-06:00"],
  ]);
  for (const event of events) {
    assert.equal(event.title, "Chemistry 101");
    assert.equal(event.category, "class");
    assert.equal(event.location, "campus");
    assert.equal(event.source.kind, "manual");
  }
});

test("the events come in the week's order, whichever day was chosen first", () => {
  assert.deepEqual(
    added({ dates: [FRIDAY, MONDAY] }).map(({ startAt }) => startAt.slice(0, 10)),
    [MONDAY, FRIDAY],
  );
});

test("each event gets an id of its own that no other event in the week has", () => {
  const taken = [`event-${NOW}`, `event-${NOW + 2}`];
  const ids = added({}, taken).map(({ id }) => id);
  assert.equal(new Set([...ids, ...taken]).size, 5);
});

test("an end before the start is on the next day", () => {
  const [shift] = added({ dates: [SATURDAY], startTime: "18:00", endTime: "02:00" });
  assert.equal(shift.startAt, "2026-12-26T18:00:00-06:00");
  assert.equal(shift.endAt, "2026-12-27T02:00:00-06:00");
  // Midnight is the end of a day here, never its start.
  const [late] = added({ dates: [SUNDAY], startTime: "22:00", endTime: "00:00" });
  assert.equal(late.endAt, "2026-12-28T00:00:00-06:00");
});

test("the form says how long an event lasts once both times are in", () => {
  assert.equal(eventMinutes({ startTime: "10:00", endTime: "10:50" }), 50);
  assert.equal(eventMinutes({ startTime: "18:00", endTime: "02:00" }), 480);
  assert.equal(eventMinutes({ startTime: "10:00", endTime: "" }), null);
  assert.equal(eventMinutes({ startTime: "", endTime: "10:00" }), null);
  assert.equal(eventMinutes({ startTime: "10:00", endTime: "10:00" }), null);
});

test("the place follows the kind of event until the student chooses one", () => {
  assert.equal(placeOf({ category: "class", location: null }), "campus");
  assert.equal(placeOf({ category: "work", location: null }), "off-campus");
  assert.equal(placeOf({ category: "personal", location: null }), "home");
  assert.equal(placeOf({ category: "work", location: "campus" }), "campus");
  assert.equal(added({ category: "work" })[0].location, "off-campus");
  assert.equal(added({ category: "work", location: "campus" })[0].location, "campus");
});

test("an incomplete form says what is missing", () => {
  assert.equal(problem({ title: "   " }), "Give the event a title.");
  assert.equal(problem({ dates: [] }), "Choose at least one day.");
  assert.equal(problem({ startTime: "" }), "Enter when the event starts and ends.");
  assert.equal(problem({ endTime: "" }), "Enter when the event starts and ends.");
  assert.equal(problem({ endTime: "10:00" }), "The event must end after it starts.");
});

test("a time that clocks skip never makes an event that ends before it starts", () => {
  // On March 8, 2026 the clocks go from 2 to 3 AM, so 2:30 means 3:30.
  const week = { dates: weekDates("2026-03-02"), timeZone: "America/Chicago" };
  const night = { dates: ["2026-03-08"], startTime: "02:30", endTime: "03:15" };
  assert.equal(problem(night, week), "The event must end after it starts.");
  assert.equal(added({ ...night, endTime: "04:00" }, [], week)[0].startAt, "2026-03-08T03:30:00-05:00");
});
