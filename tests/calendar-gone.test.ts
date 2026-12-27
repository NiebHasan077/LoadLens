import assert from "node:assert/strict";
import test from "node:test";
import { timesLabel } from "../lib/loadlens/calendar-display.ts";
import {
  changePlan,
  decidedAfter,
  importMessage,
  offersIn,
  problemWith,
  withOffers,
  type Offer,
  type WeekItems,
} from "../lib/loadlens/calendar-import.ts";
import { newWeekAfter } from "../lib/loadlens/new-week.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, PlanningSettings } from "../lib/loadlens/types.ts";
import { chemistry, icsText, LAB, problemSet, SURVEY } from "./helpers/calendar-import.ts";
import { at, task, THURSDAY, TUESDAY, WEDNESDAY, week } from "./helpers/december-week.ts";

// What an import says of the things that a calendar once held and holds no longer.

const { settings } = week([]);
const NOW = Date.parse(at(TUESDAY, "10:07"));
const EMPTY: WeekItems = { coreFixedEvents: [], drafts: [], tasks: [] };

const TALK = ["UID:talk@school", "DTSTART:20261223T200000Z", "DTEND:20261223T210000Z", "SUMMARY:Guest talk"];
const SHIFT = ["UID:shift@work", "DTSTART:20261225T000000Z", "DTEND:20261225T030000Z", "SUMMARY:Closing shift"];
const SUNDAY_SHIFT = ["UID:sunday@work", "DTSTART:20261227T180000Z", "DTEND:20261227T210000Z", "SUMMARY:Sunday shift"];

type Situation = { decisions?: string[]; isCanvas?: boolean; now?: number; settings?: PlanningSettings };

/** What this calendar offers a student with this week. */
function read(text: string, current: WeekItems, situation: Situation = {}) {
  const { decisions = [], isCanvas = false, now = NOW } = situation;
  const found = offersIn(text, isCanvas, { current, decisions, settings: situation.settings ?? settings }, now);
  assert.ok(found, "the text is not read as a calendar");
  return found.offers;
}

/** The week once the student has taken what this calendar offers, with the ticks as they are at first. */
function taking(text: string, current: WeekItems = EMPTY) {
  return withOffers(current, read(text, current), settings, NOW);
}

/** The offers of what is gone: each title with its times, whether it comes again and whether it has a tick. */
function goneIn(offers: Offer[]) {
  return offers.flatMap((offer) => {
    if (offer.kind !== "gone") return [];
    const events = offer.items.filter((item): item is FixedEvent => "startAt" in item);
    const when = timesLabel(events, settings.timezone) || offer.items.map((item) => "deadlineAt" in item && item.deadlineAt).join();
    return [[offer.title, when, offer.comesAgain, offer.isTaken]];
  });
}

const titlesOf = (items: Array<{ title: string }>) => items.map(({ title }) => title);
const without = (dates: string) => [...chemistry("09"), `EXDATE;TZID=America/Chicago:${dates}`];

test("what a calendar has no longer is offered to leave the week too, and a class that it has again later comes back", () => {
  const current = taking(icsText(chemistry("09"), LAB, problemSet("20261225"), SURVEY));
  assert.equal(titlesOf([...current.coreFixedEvents, ...current.drafts]).length, 6);

  const offers = read(icsText(without("20261223T090000,20261225T090000"), SURVEY), current);
  assert.deepEqual(goneIn(offers), [
    ["CHEM 101", "Wed, Fri 9:00 AM–9:50 AM", true, true],
    ["Organic Lab", "Thu 1:00 PM–3:50 PM", false, true],
    ["Problem set 9 [CHEM 101]", at("2026-12-25", "23:59"), false, true],
  ]);
  assert.equal(offers.length, 3);
  assert.equal(importMessage(offers), "LoadLens removed 3 events and 1 deadline.");
  assert.equal(problemWith(current, offers, settings, NOW), null);

  const next = withOffers(current, offers, settings, NOW);
  assert.deepEqual(next.coreFixedEvents, current.coreFixedEvents.slice(0, 1));
  assert.deepEqual(next.cancelled, current.coreFixedEvents.slice(1, 3));
  assert.deepEqual(titlesOf(next.drafts), ["Course survey"]);
  // Then there is nothing left to say.
  assert.deepEqual(read(icsText(without("20261223T090000,20261225T090000"), SURVEY), next), []);
  // What has no tick stays.
  const left = offers.map((offer) => ({ ...offer, isTaken: false }));
  assert.deepEqual(withOffers(current, left, settings, NOW), { ...current, cancelled: [] });
});

test("a deadline that is gone takes its task along, and only then changes the plan", () => {
  const current = taking(icsText(problemSet("20261225"), SURVEY));
  const [draft, survey] = current.drafts;
  const { deadlineAt, id, source, title } = draft;
  const estimated = { ...current, drafts: [survey], tasks: [task(id, 120, { deadlineAt, source, title })] };
  const text = icsText(SURVEY, TALK);
  for (const [week, isPlanned] of [[current, false], [estimated, true]] as const) {
    const gone = read(text, week).filter(({ kind }) => kind === "gone");
    assert.deepEqual(goneIn(gone), [[title, deadlineAt, false, true]]);
    const next = withOffers(week, gone, settings, NOW);
    assert.deepEqual([next.drafts, next.tasks], [[survey], []]);
    assert.equal(changePlan(gone), isPlanned);
    assert.equal(changePlan(gone.map((offer) => ({ ...offer, isTaken: false }))), false);
  }
  assert.equal(importMessage(read(text, current)), "LoadLens added 1 event, and removed 1 deadline.");
});

test("nothing is said of what came from another calendar, also when both have one name", () => {
  const school = icsText(chemistry("09"), LAB, TALK);
  const schoolWithoutLab = icsText(chemistry("09"), TALK);
  const work = icsText(SHIFT, SUNDAY_SHIFT);
  const named = (name: string, text: string) => text.replace("X-WR-CALNAME:School", `X-WR-CALNAME:${name}`);

  const both = taking(named("Work", work), taking(school));
  assert.equal(both.coreFixedEvents.length, 7);
  assert.deepEqual(read(school, both), []);
  assert.deepEqual(read(named("Work", work), both), []);
  assert.deepEqual(goneIn(read(schoolWithoutLab, both)).map(([title]) => title), ["Organic Lab"]);
  assert.deepEqual(goneIn(read(named("Work", icsText(SUNDAY_SHIFT)), both)).map(([title]) => title), ["Closing shift"]);
  // One that has nothing left of what the planner knows of it may be any calendar.
  assert.deepEqual(goneIn(read(named("Work", icsText(SURVEY)), both)), []);

  // As with two Outlook calendars, which are both called "Calendar".
  const alike = taking(work, taking(school));
  assert.equal(alike.coreFixedEvents.length, 7);
  assert.deepEqual(goneIn(read(schoolWithoutLab, alike)).map(([title]) => title), ["Organic Lab"]);
  assert.deepEqual(goneIn(read(icsText(SUNDAY_SHIFT), alike)), []);

  // A calendar without a name can only speak of the entries that it still holds.
  const nameless = (...events: string[][]) => icsText(...events).replace("X-WR-CALNAME:School\r\n", "");
  const unknown = taking(nameless(chemistry("09"), LAB, TALK));
  assert.deepEqual(goneIn(read(nameless(without("20261223T090000"), TALK), unknown)).map(([title]) => title), ["CHEM 101"]);
});

test("a calendar that ends before an entry says nothing of it, unless it is known to go on", () => {
  const current = taking(icsText(TALK, LAB));
  assert.deepEqual(read(icsText(TALK), current), []);
  assert.deepEqual(goneIn(read(icsText(TALK, SURVEY), current)).map(([title]) => title), ["Organic Lab"]);
  // Canvas sends the year ahead.
  assert.deepEqual(goneIn(read(icsText(TALK), current, { isCanvas: true })).map(([title]) => title), ["Organic Lab"]);
  // But it sends no more than 1,000 entries, and then some can be missing.
  const others = Array.from({ length: 999 }, (_, index) => [`UID:old-${index}`, "DTSTART:20261201T150000Z", "SUMMARY:Over"]);
  assert.deepEqual(read(icsText(TALK, ...others), current, { isCanvas: true }), []);
  assert.equal(read(icsText(TALK, ...others.slice(1)), current, { isCanvas: true }).length, 1);

  // The rule of a series says itself when that is over.
  const classes = taking(icsText(chemistry("09")));
  const [uid, start, length, rule, summary] = chemistry("09");
  assert.deepEqual(goneIn(read(icsText([uid, start, length, `${rule};UNTIL=20261222T000000Z`, summary]), classes)), [
    ["CHEM 101", "Wed, Fri 9:00 AM–9:50 AM", false, true],
  ]);

  // Without a rule, the dates of a class are entries like any other, although they share a UID.
  const lessons = ["21", "23", "25"].map((day) => ["UID:chem@school", `DTSTART:202612${day}T150000Z`, "DURATION:PT50M", "SUMMARY:CHEM 101"]);
  const listed = taking(icsText(...lessons));
  assert.equal(listed.coreFixedEvents.length, 3);
  assert.deepEqual(read(icsText(...lessons.slice(0, 2)), listed), []);
  assert.deepEqual(goneIn(read(icsText(...lessons.slice(0, 2), SURVEY), listed)).map(([title]) => title), ["CHEM 101"]);
});

test("a class comes again when its calendar has it later on that weekday at that time, and nothing else does", () => {
  const current = taking(icsText(chemistry("09"), SURVEY));
  const renamed = { ...current, coreFixedEvents: current.coreFixedEvents.map((event) => ({ ...event, title: "Chemistry" })) };
  assert.deepEqual(goneIn(read(icsText(without("20261223T090000"), SURVEY), renamed)), [
    ["Chemistry", "Wed 9:00 AM–9:50 AM", true, true],
  ]);

  const labs = [canvasLab(55, "20261224"), canvasLab(56, "20261231", "20"), canvasLab(57, "20270108")];
  const [, ...elsewhere] = labs;
  const goneOf = (...events: string[][]) => goneIn(read(icsText(...events, SURVEY), taking(icsText(...labs, SURVEY)), { isCanvas: true }));
  assert.deepEqual(goneOf(...elsewhere), [["Organic Lab", "Thu 1:00 PM–2:50 PM", false, true]]);
  assert.deepEqual(goneOf(...elsewhere, canvasLab(58, "20270114")), [["Organic Lab", "Thu 1:00 PM–2:50 PM", true, true]]);

  // LoadLens plans nothing personal for the week after, so it could not come back by itself.
  const gym = ["UID:gym@home", "DTSTART;TZID=America/Chicago:20261224T170000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY", "SUMMARY:Gym"];
  assert.deepEqual(goneIn(read(icsText([...gym, "EXDATE;TZID=America/Chicago:20261224T170000"]), taking(icsText(gym)))), [
    ["Gym", "Thu 5:00 PM–6:00 PM", false, true],
  ]);
});

test("a calendar that breaks off, or whose entry makes no sense, says nothing of it", () => {
  const current = taking(icsText(TALK, LAB, SURVEY));
  const text = icsText(TALK, SURVEY);
  assert.equal(read(text, current).length, 1);
  assert.deepEqual(read(text.replace("END:VCALENDAR", ""), current), []);
  assert.deepEqual(read(text.replace("END:VCALENDAR", ""), current, { isCanvas: true }), []);
  const [uid, , ...rest] = LAB;
  assert.deepEqual(read(icsText(TALK, [uid, "DTSTART:soon", ...rest], SURVEY), current), []);
});

test("only what is still ahead in the week on screen counts, at the time that the student gave it", () => {
  const current = taking(icsText(chemistry("09"), LAB, problemSet("20261223"), SURVEY));
  const text = icsText(SURVEY, without("20261221T090000,20261223T090000,20261225T090000"));
  const titlesAt = (date: string, time: string) => goneIn(read(text, current, { now: Date.parse(at(date, time)) }))
    .map(([title, when]) => `${title}, ${when}`);
  assert.deepEqual(titlesAt(WEDNESDAY, "09:00"), [
    "CHEM 101, Fri 9:00 AM–9:50 AM",
    "Organic Lab, Thu 1:00 PM–3:50 PM",
    `Problem set 9 [CHEM 101], ${at(WEDNESDAY, "23:59")}`,
  ]);
  assert.deepEqual(titlesAt(THURSDAY, "13:00"), ["CHEM 101, Fri 9:00 AM–9:50 AM"]);

  // A student who goes to another section is told of the time that they know.
  const [monday, wednesday, friday, lab] = current.coreFixedEvents;
  const moved = { ...wednesday, startAt: at(THURSDAY, "11:00"), endAt: at(THURSDAY, "11:50") };
  const onlyMoved = { ...EMPTY, coreFixedEvents: [monday, moved] };
  assert.deepEqual(goneIn(read(text, onlyMoved)), [["CHEM 101", "Thu 11:00 AM–11:50 AM", true, true]]);
  // The calendar is not read for last week, so what the student moved from there is not judged.
  const [start, end] = [at("2026-12-18", "09:00"), at("2026-12-18", "09:50")];
  const fromLastWeek = { ...moved, source: { ...moved.source, externalId: "chem@school/2026-12-18", externalTime: `${start}/${end}` } };
  assert.deepEqual(read(text, { ...EMPTY, coreFixedEvents: [monday, fromLastWeek] }).filter(({ kind }) => kind === "gone"), []);
  // What comes in a later week is asked for when that is on screen.
  const later = { ...lab, startAt: at("2026-12-31", "13:00"), endAt: at("2026-12-31", "14:00") };
  assert.deepEqual(goneIn(read(text, { ...EMPTY, coreFixedEvents: [friday, later] })).map(([title]) => title), ["CHEM 101"]);
});

/** As Canvas writes the lab of one date: each with an id of its own. */
const canvasLab = (id: number, date: string, hour = "19") =>
  [`UID:event-calendar-event-${id}`, `DTSTART:${date}T${hour}0000Z`, "DURATION:PT1H50M", "SUMMARY:Organic Lab"];

test("a class that LoadLens has copied into a new week is missed there too, though each date has its own id", () => {
  const labs = [canvasLab(55, "20261224"), canvasLab(56, "20261231"), canvasLab(57, "20270107")];
  const first = taking(icsText(...labs, SURVEY));
  const saved = startingWeek({ ...first, routineExceptions: {}, settings }, NOW);
  const now = Date.parse(at("2026-12-28", "07:00"));
  const { week: next } = newWeekAfter(saved, now);
  const [copy] = next.coreFixedEvents;
  assert.deepEqual([copy.title, copy.startAt], ["Organic Lab", at("2026-12-31", "13:00")]);
  const again = (current: WeekItems, ...events: string[][]) =>
    read(icsText(...events), current, { isCanvas: true, now, settings: next.settings });
  const kinds = (offers: Offer[]) => offers.map(({ isTaken, kind, title }) => [kind, title, isTaken]);

  assert.deepEqual(again(next, ...labs), []);
  // There is none this week, and one in the next.
  const [lab55, , lab57] = labs;
  assert.deepEqual(goneIn(again(next, lab55, lab57)), [["Organic Lab", "Thu 1:00 PM–2:50 PM", true, true]]);
  // Canvas forgets a date after a month. Then only its name tells that the calendar is the same.
  assert.deepEqual(goneIn(again({ ...next, drafts: first.drafts }, SURVEY, lab57)), [["Organic Lab", "Thu 1:00 PM–2:50 PM", true, true]]);
  // It has moved by an hour, or takes an hour longer, under its new id.
  const longer = canvasLab(56, "20261231").map((line) => line.replace("PT1H50M", "PT2H50M"));
  for (const changed of [canvasLab(56, "20261231", "20"), longer]) {
    assert.deepEqual(kinds(again(next, lab55, changed, lab57)), [
      ["gone", "Organic Lab", true],
      ["events", "Organic Lab", true],
    ]);
  }
  // The student has a name of their own for it, and nothing else is there at that time.
  const renamed = { ...next, coreFixedEvents: [{ ...copy, title: "Lab with Dr. Lee" }] };
  assert.deepEqual(kinds(again(renamed, ...labs)), [["events", "Organic Lab", false]]);
});

test("what the student keeps is not asked for again in Canvas, and what comes back is new", () => {
  const text = icsText(TALK, LAB, SURVEY);
  const first = read(text, EMPTY, { isCanvas: true });
  const current = withOffers(EMPTY, first, settings, NOW);
  const decisions = decidedAfter([], first, NOW);
  const without_ = icsText(TALK, SURVEY);
  const offers = read(without_, current, { decisions, isCanvas: true });
  assert.deepEqual(offers.map(({ isDecided, isSuggested, title }) => [title, isDecided, isSuggested]), [["Organic Lab", false, true]]);

  const kept = decidedAfter(decisions, offers.map((offer) => ({ ...offer, isTaken: false })), NOW);
  const later = read(without_, current, { decisions: kept, isCanvas: true });
  assert.deepEqual(later.map(({ isDecided, isSuggested, isTaken }) => [isDecided, isSuggested, isTaken]), [[true, false, false]]);
  assert.deepEqual(read(text, current, { decisions: kept, isCanvas: true }), []);
  // A file is offered whole each time.
  assert.equal(read(without_, current, { decisions: kept })[0].isTaken, true);

  // The student lets it go. When the teacher has it again, they hear of it.
  const gone = withOffers(current, offers, settings, NOW);
  const after = decidedAfter(decisions, offers, NOW);
  assert.deepEqual(read(without_, gone, { decisions: after, isCanvas: true }), []);
  assert.deepEqual(read(text, gone, { decisions: after, isCanvas: true }).map(({ isTaken, title }) => [title, isTaken]), [["Organic Lab", true]]);
  assert.equal(after.length, decisions.length - 1);
});

test("what has moved to another season has moved, and is not gone", () => {
  const current = taking(icsText(TALK, problemSet("20261223")));
  const offers = read(icsText(TALK, problemSet("20270615"), SURVEY), current);
  assert.deepEqual(offers.map(({ kind, title }) => [kind, title]), [
    ["change", "Problem set 9 [CHEM 101]"],
    ["deadline", "Course survey"],
  ]);
  assert.equal(withOffers(current, offers, settings, NOW).drafts[0].deadlineAt, "2027-06-15T23:59:00-05:00");
});
