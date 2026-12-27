import assert from "node:assert/strict";
import test from "node:test";
import { timesLabel } from "../lib/loadlens/calendar-display.ts";
import { decidedAfter, decisionToKeep, MOST_DECISIONS } from "../lib/loadlens/calendar-decisions.ts";
import {
  changePlan,
  importMessage,
  offersIn,
  problemWith,
  withOffers,
  type Offer,
  type WeekItems,
} from "../lib/loadlens/calendar-import.ts";
import { newWeekAfter, weekAhead } from "../lib/loadlens/new-week.ts";
import type { WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, PlanningSettings } from "../lib/loadlens/types.ts";
import { chemistry, icsText, LAB, ORIENTATION, problemSet, SPRING, SURVEY } from "./helpers/calendar-import.ts";
import { at, task, THURSDAY, TUESDAY, WEDNESDAY, week } from "./helpers/december-week.ts";

// What an import says of the things that a calendar once held and holds no longer.

const { settings } = week([]);
const NOW = Date.parse(at(TUESDAY, "10:07"));
/** The week of January 4. */
const JANUARY = { ...settings, horizonStartAt: at("2027-01-04", "08:00"), horizonEndAt: at("2027-01-10", "21:00") };
const EMPTY: WeekItems = { coreFixedEvents: [], drafts: [], tasks: [] };

/** A file of the whole calendar with these events, which goes on for months. */
const school = (...events: string[][]) => icsText(ORIENTATION, ...events, SPRING);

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
/** The offers in short: what each one is, its title and whether it has a tick. */
const kinds = (offers: Offer[]) => offers.map(({ isTaken, kind, title }) => [kind, title, isTaken]);
const without = (dates: string) => [...chemistry("09"), `EXDATE;TZID=America/Chicago:${dates}`];

test("what a calendar has no longer is offered to leave the week too, and a class that it has again later comes back", () => {
  const current = taking(school(chemistry("09"), LAB, problemSet("20261225"), SURVEY));
  assert.equal(titlesOf([...current.coreFixedEvents, ...current.drafts]).length, 6);

  const later = school(without("20261223T090000,20261225T090000"), SURVEY);
  const offers = read(later, current);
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
  assert.deepEqual(read(later, next), []);
  // What has no tick stays.
  const left = offers.map((offer) => ({ ...offer, isTaken: false }));
  assert.deepEqual(withOffers(current, left, settings, NOW), { ...current, cancelled: [] });
});

test("a deadline that is gone takes its task along, and only then changes the plan", () => {
  const current = taking(school(problemSet("20261225"), SURVEY));
  const [draft, survey] = current.drafts;
  const { deadlineAt, id, source, title } = draft;
  const estimated = { ...current, drafts: [survey], tasks: [task(id, 120, { deadlineAt, source, title })] };
  const text = school(SURVEY, TALK);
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

test("an event is gone although something else takes place at its time, or its entry has no time any more", () => {
  const hours = ["UID:hours@school", TALK[1], TALK[2], "SUMMARY:Office hours"];
  const all = read(school(TALK, hours), EMPTY).map((offer) => ({ ...offer, isTaken: true }));
  const both = withOffers(EMPTY, all, settings, NOW);
  assert.deepEqual(titlesOf(both.coreFixedEvents), ["Guest talk", "Office hours"]);
  assert.deepEqual(kinds(read(school(hours), both)), [["gone", "Guest talk", true]]);

  const [uid, , , title] = TALK;
  const wholeDay = read(school([uid, "DTSTART;VALUE=DATE:20261223", title]), taking(school(TALK)));
  assert.deepEqual(kinds(wholeDay), [["gone", "Guest talk", true], ["all-day", "Guest talk", false]]);
});

test("nothing is said of what came from another calendar, also when both have one name", () => {
  const first = school(chemistry("09"), LAB, TALK);
  const firstWithoutLab = school(chemistry("09"), TALK);
  const work = school(SHIFT, SUNDAY_SHIFT);
  const named = (name: string, text: string) => text.replace("X-WR-CALNAME:School", `X-WR-CALNAME:${name}`);

  const both = taking(named("Work", work), taking(first));
  assert.equal(both.coreFixedEvents.length, 7);
  assert.deepEqual(read(first, both), []);
  assert.deepEqual(read(named("Work", work), both), []);
  assert.deepEqual(goneIn(read(firstWithoutLab, both)).map(([title]) => title), ["Organic Lab"]);
  assert.deepEqual(goneIn(read(named("Work", school(SUNDAY_SHIFT)), both)).map(([title]) => title), ["Closing shift"]);
  // One that has nothing left of what the planner knows of it may be any calendar.
  assert.deepEqual(goneIn(read(named("Work", school(SURVEY)), both)), []);

  // As with two calendars of one program, which calls each one "Home" at first.
  const alike = taking(work, taking(first));
  assert.equal(alike.coreFixedEvents.length, 7);
  assert.deepEqual(goneIn(read(firstWithoutLab, alike)).map(([title]) => title), ["Organic Lab"]);
  assert.deepEqual(goneIn(read(school(SUNDAY_SHIFT), alike)), []);

  // A calendar without a name can only speak of the entries that it still holds.
  const nameless = (...events: string[][]) => school(...events).replace("X-WR-CALNAME:School\r\n", "");
  const unknown = taking(nameless(chemistry("09"), LAB, TALK));
  assert.deepEqual(goneIn(read(nameless(without("20261223T090000"), TALK), unknown)).map(([title]) => title), ["CHEM 101"]);
});

test("a calendar with the same name and one of the same entries is not taken for the other", () => {
  const party = ["UID:party@both", "DTSTART:20261223T230000Z", "DTEND:20261224T010000Z", "SUMMARY:Holiday party"];
  // A series counts once, although it is five events of the week.
  const standUp = ["UID:standup@both", "DTSTART:20261130T140000Z", "DURATION:PT15M", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "SUMMARY:Stand-up"];
  for (const shared of [party, standUp]) {
    const current = taking(school(LAB, TALK, SURVEY, shared));
    const offers = read(school(shared, SUNDAY_SHIFT), current);
    assert.deepEqual(kinds(offers), [["events", "Sunday shift", true]]);
    // So nobody can say later that the shift is gone from the first one.
    const both = withOffers(current, offers, settings, NOW);
    assert.equal(both.coreFixedEvents.at(-1)?.source.calendarId, undefined);
    assert.deepEqual(read(school(LAB, TALK, SURVEY, shared), both), []);
  }

  // Where each calendar has an id beside its name, it speaks for itself.
  const outlook = (id: string, ...events: string[][]) =>
    school(...events).replace("X-WR-CALNAME:School", `X-WR-CALNAME:School\r\nX-WR-RELCALID:${id}`);
  const two = taking(outlook("2", party, SUNDAY_SHIFT), taking(outlook("1", LAB, party)));
  assert.deepEqual(kinds(read(outlook("1", party), two)), [["gone", "Organic Lab", true]]);
  assert.deepEqual(kinds(read(outlook("2", party), two)), []);
  assert.deepEqual(kinds(read(outlook("2", TALK), taking(outlook("2", TALK, SUNDAY_SHIFT), two))), [["gone", "Sunday shift", true]]);
});

test("a file says nothing of the days that it does not cover, and Canvas covers them all", () => {
  const classAndLab = taking(school(chemistry("09"), LAB));
  const goneFrom = (text: string) => goneIn(read(text, classAndLab)).map(([title]) => title);
  assert.deepEqual(goneFrom(icsText(ORIENTATION, chemistry("09"), SURVEY)), ["Organic Lab"]);
  // The class goes on for months in a file of any few days, since that holds its whole rule.
  assert.deepEqual(goneFrom(icsText(ORIENTATION, TALK, chemistry("09"))), [], "the file ends before the lab");
  assert.deepEqual(goneFrom(icsText(chemistry("09"), SURVEY, SPRING)), [], "the file begins after the lab");
  assert.deepEqual(goneFrom(icsText(chemistry("09"))), []);
  // Outlook writes into the file which days the student has chosen.
  const chosen = (from: string, to: string) => icsText(chemistry("09"), TALK, SURVEY)
    .replace("X-WR-CALNAME:School", `X-WR-CALNAME:School\r\nX-CLIPSTART:${from}T060000Z\r\nX-CLIPEND:${to}T060000Z`);
  assert.deepEqual(goneFrom(chosen("20261221", "20261228")), ["Organic Lab"]);
  assert.deepEqual(goneFrom(chosen("20261221", "20261224")), []);
  assert.deepEqual(goneFrom(chosen("20261225", "20270101")), []);

  // Canvas sends the year ahead.
  const current = taking(icsText(TALK, LAB));
  assert.deepEqual(goneIn(read(icsText(TALK), current, { isCanvas: true })).map(([title]) => title), ["Organic Lab"]);
  // But it sends no more than 1,000 entries, and then some can be missing.
  const others = Array.from({ length: 999 }, (_, index) => [`UID:old-${index}`, "DTSTART:20261201T150000Z", "SUMMARY:Over"]);
  assert.deepEqual(read(icsText(TALK, ...others), current, { isCanvas: true }), []);
  assert.equal(read(icsText(TALK, ...others.slice(1)), current, { isCanvas: true }).length, 1);

  // The rule of a series says itself when that is over.
  const classes = taking(icsText(chemistry("09")));
  const [uid, start, length, rule, summary] = chemistry("09");
  assert.deepEqual(goneIn(read(icsText([uid, start, length, `${rule};UNTIL=20261222T000000Z`, summary]), classes)), [
    ["CHEM 101", "Mon, Wed, Fri 9:00 AM–9:50 AM", false, true],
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
  const longer = canvasLab(58, "20270114").map((line) => line.replace("PT1H50M", "PT2H50M"));
  assert.deepEqual(goneOf(...elsewhere, longer), [["Organic Lab", "Thu 1:00 PM–2:50 PM", false, true]]);

  // The student has a name of their own for the lab. What else is there of it tells what the calendar calls it.
  const named = (text: string) => {
    const known = taking(text);
    return { ...known, coreFixedEvents: known.coreFixedEvents.map((event) => ({ ...event, title: "Lab with Dr. Lee" })) };
  };
  const [wednesday, thursday, nextThursday] = [canvasLab(54, "20261223"), canvasLab(55, "20261224"), canvasLab(56, "20261231")];
  assert.deepEqual(goneIn(read(icsText(wednesday, nextThursday), named(icsText(wednesday, thursday)), { isCanvas: true })), [
    ["Lab with Dr. Lee", "Thu 1:00 PM–2:50 PM", true, true],
  ]);
  const weekly = ["UID:lab@school", "DTSTART;TZID=America/Chicago:20260827T130000", "DURATION:PT2H", "RRULE:FREQ=WEEKLY", "SUMMARY:CHEM 101 lab"];
  assert.deepEqual(goneIn(read(icsText([...weekly, "EXDATE;TZID=America/Chicago:20261224T130000"]), named(icsText(weekly)))), [
    ["Lab with Dr. Lee", "Thu 1:00 PM–3:00 PM", true, true],
  ]);

  // The night before the week is read too, but it says nothing of the weeks after.
  const night = (id: number, date: string) =>
    [`UID:night-${id}@work`, `DTSTART;TZID=America/Chicago:${date}T230000`, "DURATION:PT8H", "SUMMARY:Night shift"];
  assert.deepEqual(goneIn(read(school(night(1, "20261220"), LAB), taking(school(night(1, "20261220"), night(2, "20261227"), LAB)))), [
    ["Night shift", "Sun 11:00 PM–7:00 AM", false, true],
  ]);

  // Of one class, only the Wednesdays come again.
  const lesson = (id: number, date: string) =>
    [`UID:event-calendar-event-${id}`, `DTSTART:${date}T150000Z`, "DURATION:PT50M", "SUMMARY:CHEM 101"];
  const lessons = taking(icsText(lesson(61, "20261223"), lesson(62, "20261225"), SURVEY));
  assert.deepEqual(goneIn(read(icsText(lesson(63, "20261230"), SURVEY), lessons, { isCanvas: true })), [
    ["CHEM 101", "Wed 9:00 AM–9:50 AM", true, true],
    ["CHEM 101", "Fri 9:00 AM–9:50 AM", false, true],
  ]);

  // LoadLens plans nothing personal for the week after, so it could not come back by itself.
  const gym = ["UID:gym@home", "DTSTART;TZID=America/Chicago:20261224T170000", "DURATION:PT1H", "RRULE:FREQ=WEEKLY", "SUMMARY:Gym"];
  assert.deepEqual(goneIn(read(icsText([...gym, "EXDATE;TZID=America/Chicago:20261224T170000"]), taking(icsText(gym)))), [
    ["Gym", "Thu 5:00 PM–6:00 PM", false, true],
  ]);
});

test("a calendar that breaks off, or whose entry makes no sense, says nothing of it", () => {
  const current = taking(school(TALK, LAB, SURVEY));
  const text = school(TALK, SURVEY);
  assert.equal(read(text, current).length, 1);
  assert.deepEqual(read(text.replace("END:VCALENDAR", ""), current), []);
  assert.deepEqual(read(text.replace("END:VCALENDAR", ""), current, { isCanvas: true }), []);
  const [uid, , ...rest] = LAB;
  assert.deepEqual(read(school(TALK, [uid, "DTSTART:soon", ...rest], SURVEY), current), []);
});

test("only what is still ahead in the week on screen counts, at the time that the student gave it", () => {
  const current = taking(school(chemistry("09"), LAB, TALK, problemSet("20261223"), SURVEY));
  const text = school(SURVEY, without("20261221T090000,20261223T090000,20261225T090000"));
  const titlesAt = (date: string, time: string) =>
    goneIn(read(text, current, { isCanvas: true, now: Date.parse(at(date, time)) })).map(([title, when]) => `${title}, ${when}`);
  assert.deepEqual(titlesAt(WEDNESDAY, "09:00"), [
    "CHEM 101, Fri 9:00 AM–9:50 AM",
    "Guest talk, Wed 2:00 PM–3:00 PM",
    "Organic Lab, Thu 1:00 PM–3:50 PM",
    `Problem set 9 [CHEM 101], ${at(WEDNESDAY, "23:59")}`,
  ]);
  // The lab has begun, but it is a class that the calendar does not have again, and LoadLens would take it along into the week after.
  assert.deepEqual(titlesAt(THURSDAY, "13:00"), ["CHEM 101, Fri 9:00 AM–9:50 AM", "Organic Lab, Thu 1:00 PM–3:50 PM"]);

  // A student who goes to another section is told of the time that they know.
  const [monday, wednesday, friday, , lab] = current.coreFixedEvents;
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

  assert.deepEqual(again(next, ...labs), []);
  // There is none this week, and one in the next.
  const [lab55, , lab57] = labs;
  assert.deepEqual(goneIn(again(next, lab55, lab57)), [["Organic Lab", "Thu 1:00 PM–2:50 PM", true, true]]);
  // Canvas forgets a date after a month. Then only its name tells that the calendar is the same.
  assert.deepEqual(goneIn(again({ ...next, drafts: first.drafts }, SURVEY, lab57)), [["Organic Lab", "Thu 1:00 PM–2:50 PM", true, true]]);
  const [startAt, endAt] = [at("2026-12-30", "14:00"), at("2026-12-30", "14:50")];
  const tutorial = {
    ...copy, id: "tutorial", title: "Tutorial", startAt, endAt,
    source: { ...copy.source, externalId: "event-calendar-event-20", externalTime: `${startAt}/${endAt}` },
  };
  const sameTutorial = ["UID:event-calendar-event-21", "DTSTART:20261230T200000Z", "DURATION:PT50M", "SUMMARY:Tutorial"];
  assert.deepEqual(goneIn(again({ ...next, coreFixedEvents: [copy, tutorial] }, sameTutorial, lab57)), [
    ["Organic Lab", "Thu 1:00 PM–2:50 PM", true, true],
  ]);
  // Last week's lab takes place this Wednesday, beside this week's own.
  assert.deepEqual(kinds(again(next, canvasLab(55, "20261230"), labs[1], lab57)), [["events", "Organic Lab", true]]);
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

  // They go to another section, so the calendar has it at another time than their week.
  const moved = { ...copy, startAt: at("2026-12-31", "16:00"), endAt: at("2026-12-31", "17:50") };
  assert.deepEqual(again({ ...next, coreFixedEvents: [moved] }, ...labs), []);
  // Nor is theirs gone when they have taken the calendar's too.
  const [other] = withOffers(EMPTY, again(EMPTY, lab55, labs[1]), next.settings, now).coreFixedEvents;
  assert.deepEqual(again({ ...next, coreFixedEvents: [moved, other] }, ...labs), []);
});

test("two entries with one title at one time are each the event that came from it", () => {
  // As the labs of two sections, one of which the student has given a name of their own.
  const text = icsText(canvasLab(55, "20261224"), canvasLab(56, "20261224"));
  const current = taking(text);
  const [first, second] = current.coreFixedEvents;
  assert.equal(current.coreFixedEvents.length, 2);
  for (const coreFixedEvents of [[{ ...first, title: "My lab" }, second], [first, { ...second, title: "My lab" }]]) {
    assert.deepEqual(read(text, { ...current, coreFixedEvents }, { isCanvas: true }), []);
  }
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

test("what the student keeps stays kept in the weeks after, where LoadLens has a copy of it", () => {
  const weekly = (title: string, hour: string, from: number) =>
    ["20261224", "20261231", "20270107", "20270114"].map((date, index) =>
      [`UID:event-calendar-event-${from + index}`, `DTSTART:${date}T${hour}0000Z`, "DURATION:PT50M", `SUMMARY:${title}`]);
  const lecture = weekly("HIST 20", "17", 10);
  const text = icsText(...lecture);
  const canvas = { isCanvas: true };
  const first = withOffers(EMPTY, read(icsText(...lecture, ...weekly("Chemistry tutorial", "20", 20)), EMPTY, canvas), settings, NOW);
  const begun = startingWeek({ ...first, routineExceptions: {}, settings }, NOW);
  const kept = read(text, first, canvas).map((offer) => ({ ...offer, isTaken: false }));
  assert.deepEqual(goneIn(kept), [["Chemistry tutorial", "Thu 2:00 PM–2:50 PM", false, false]]);
  const saved = { ...begun, calendarDecisions: decidedAfter([], kept, NOW) };
  const isKeptIn = (current: WeeklyPlannerSnapshot, now: number) => {
    const offers = read(text, current, { ...canvas, decisions: current.calendarDecisions, now, settings: current.settings });
    return offers.length === 1 && offers.every(({ isDecided, isTaken, title }) => title === "Chemistry tutorial" && isDecided && !isTaken);
  };
  assert.ok(isKeptIn(saved, NOW));

  let current: WeeklyPlannerSnapshot = saved;
  const [, second, third] = ["2026-12-28", "2027-01-04", "2027-01-11"].map((monday) => {
    const now = Date.parse(at(monday, "07:00"));
    current = newWeekAfter(current, now).week;
    assert.ok(isKeptIn(current, now), monday);
    return now;
  });
  assert.ok(isKeptIn(newWeekAfter(saved, third).week, third), "after two weeks away");

  // It is next week that the student looks at, or has planned before they decided.
  const { next } = weekAhead(saved);
  assert.ok(isKeptIn(next, NOW));
  const { drafts, ...nextWeek } = weekAhead(begun).next;
  assert.deepEqual(drafts, []);
  for (const now of [Date.parse(at("2026-12-28", "07:00")), second]) {
    assert.ok(isKeptIn(newWeekAfter({ ...saved, nextWeek }, now).week, now), new Date(now).toISOString());
  }
});

test("a new week holds no more decisions than there is room for, and keeps the latest", () => {
  const texts = [icsText(canvasLab(55, "20261224"), SURVEY), icsText(SURVEY)];
  const first = withOffers(EMPTY, read(texts[0], EMPTY, { isCanvas: true }), settings, NOW);
  const kept = read(texts[1], first, { isCanvas: true }).map((offer) => ({ ...offer, isTaken: false }));
  const others = Array.from({ length: MOST_DECISIONS }, (_, index) => `${at(THURSDAY, "12:00")} other-${index}`);
  const calendarDecisions = decidedAfter(others, kept, NOW);
  assert.equal(calendarDecisions.length, MOST_DECISIONS);
  const saved = { ...startingWeek({ ...first, routineExceptions: {}, settings }, NOW), calendarDecisions };
  const { week: next } = newWeekAfter(saved, Date.parse(at("2026-12-28", "07:00")));
  const [copy] = next.coreFixedEvents;
  assert.deepEqual(next.calendarDecisions, [...calendarDecisions.slice(1), decisionToKeep(copy)]);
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

/** As Canvas writes an assignment. When its date differs for a section, its entry has another UID and title. */
const assignment = (date: string, section?: string) => [
  `UID:event-assignment-${section ? "override-77" : "9"}`,
  `DTSTART;VALUE=DATE:${date}`,
  `SUMMARY:Lab report${section ? ` (${section})` : ""} [CHEM 101]`,
  "URL;VALUE=URI:https://canvas.example.edu/calendar?include_contexts=course_1&month=12&year=2026#assignment_9",
];

test("a deadline that Canvas moves for one section keeps its task, whatever the student calls that", () => {
  const [draft] = taking(icsText(assignment("20261224"), TALK)).drafts;
  const { deadlineAt, id, source } = draft;
  const report = task(id, 180, { deadlineAt, source, title: "Report on the lab" });
  const current = { ...EMPTY, tasks: [report] };
  // To this week, the next one, and one that LoadLens would not show yet.
  for (const date of ["2026-12-26", "2026-12-30", "2027-01-14"]) {
    const text = icsText(assignment(date.replaceAll("-", ""), "CHEM 101-2 (evening)"), TALK);
    const offers = read(text, current, { isCanvas: true });
    assert.deepEqual(kinds(offers), [["change", "Report on the lab", true], ["events", "Guest talk", true]]);
    const next = withOffers(current, offers, settings, NOW);
    const moved = { ...report, deadlineAt: at(date, "23:59"), source: { ...source, externalTime: at(date, "23:59") } };
    assert.deepEqual([next.tasks, next.drafts], [[moved], []]);
    assert.deepEqual(read(text, next, { isCanvas: true }), []);
    // The teacher takes the date of the section back.
    assert.deepEqual(kinds(read(icsText(assignment("20261224"), TALK), next, { isCanvas: true })), [["change", "Report on the lab", true]]);
  }
});

test("a deadline that is in its calendar as a new entry with another date has moved, if its name is the only one", () => {
  const due = (uid: string, date: string, title = "Essay") => [`UID:${uid}@school`, `DTSTART:${date}T230000Z`, `SUMMARY:${title}`];
  const [draft] = taking(school(due("a", "20261224"), TALK)).drafts;
  const { deadlineAt, id, source, title } = draft;
  const essay = task(id, 240, { deadlineAt, source, title });
  const [talk] = taking(school(TALK)).coreFixedEvents;
  const current = { ...EMPTY, coreFixedEvents: [talk], tasks: [essay] };
  const offersWith = (...events: string[][]) => read(school(TALK, ...events), current);

  for (const date of ["2026-12-27", "2027-01-20"]) {
    const text = school(TALK, due("b", date.replaceAll("-", "")));
    const offers = read(text, current);
    assert.deepEqual(kinds(offers), [["change", "Essay", true]]);
    const next = withOffers(current, offers, settings, NOW);
    const externalTime = at(date, "17:00");
    assert.deepEqual(next.tasks, [{ ...essay, deadlineAt: externalTime, source: { ...source, externalId: "b@school", externalTime } }]);
    assert.deepEqual(read(text, next), []);
  }

  // Any of these can be the one that has moved, or none.
  const sureness = (offers: Offer[]) => offers.flatMap((offer) => offer.kind === "gone" ? [[offer.isTaken, offer.isUnsure]] : []);
  const [saturday, january] = [due("b", "20261226"), due("c", "20270108")];
  assert.deepEqual(kinds(offersWith(saturday, january)), [["gone", "Essay", false], ["deadline", "Essay", true]]);
  assert.deepEqual(sureness(offersWith(saturday, january)), [[false, true]]);
  assert.deepEqual(sureness(offersWith(due("b", "20261226", "Essay (Section 2)"))), [[false, true]]);
  for (const [before, after, isUnsure] of [
    ["Essay (Section 2)", "Essay", true],
    ["Essay (Section 2) [HIST 7]", "Essay [HIST 7]", true],
    ["Essay [HIST 7]", "Essay (Section 2) [HIST 7]", true],
    ["Essay [HIST 7]", "Essay (Section 2) [ENG 3]", false],
    ["Essay [HIST 7]", "Essay (Section 2)", false],
  ] as const) {
    const offers = read(school(TALK, due("b", "20261226", after)), { ...current, tasks: [{ ...essay, title: before }] });
    assert.deepEqual(sureness(offers), [[!isUnsure, isUnsure]], `${before}, ${after}`);
  }
  // It has a new name at the same moment.
  assert.deepEqual(sureness(offersWith(due("b", "20261224", "First version of the text"))), [[false, true]]);
  assert.deepEqual(sureness(offersWith(due("b", "20261225", "First version of the text"))), [[true, false]]);
  // What the week has already, what is over and what only begins alike are other deadlines.
  const known = withOffers(EMPTY, read(school(january), EMPTY, { now: Date.parse(at("2027-01-05", "09:00")), settings: JANUARY }), JANUARY, NOW + 1);
  const both = { ...current, drafts: known.drafts };
  assert.equal(known.drafts.length, 1);
  assert.deepEqual(sureness(read(school(TALK, january), both)), [[true, false]]);
  assert.deepEqual(sureness(offersWith(due("b", "20261221"), due("c", "20261226", "Essay 2"))), [[true, false]]);
  // Two are missing and one is new.
  const two = { ...current, drafts: [{ ...draft, id: "second", source: { ...source, externalId: "a2@school" } }] };
  assert.deepEqual(kinds(read(school(TALK, saturday, SURVEY), { ...two, drafts: [...two.drafts, ...taking(school(SURVEY)).drafts] })), [
    ["gone", "Essay", false],
    ["gone", "Essay", false],
    ["deadline", "Essay", true],
  ]);
  // Of another calendar it is no news at all.
  assert.deepEqual(kinds(read(school(saturday), current)), [["deadline", "Essay", true]]);
});

test("a class that leaves this week once is at its time in the weeks between", () => {
  const weekly = ["UID:lab@school", "DTSTART;TZID=America/Chicago:20260827T130000", "DURATION:PT2H", "RRULE:FREQ=WEEKLY", "SUMMARY:CHEM 101 lab"];
  const onFriday = ["UID:lab@school", "RECURRENCE-ID;TZID=America/Chicago:20261224T130000", "DTSTART;TZID=America/Chicago:20270108T100000", "DURATION:PT2H", "SUMMARY:CHEM 101 lab"];
  const byId = [canvasLab(56, "20261231"), canvasLab(57, "20270107"), canvasLab(58, "20270114")];
  const times = ({ coreFixedEvents }: WeekItems) => coreFixedEvents.map(({ startAt }) => startAt.slice(0, 16)).sort();
  for (const [isCanvas, before, after] of [
    [false, icsText(weekly), icsText(weekly, onFriday)],
    // Each date with an id of its own, which the copies in the weeks after do not have.
    [true, icsText(canvasLab(55, "20261224"), ...byId), icsText(canvasLab(55, "20270108", "16"), ...byId)],
  ] as const) {
    const first = taking(before);
    const [lab] = first.coreFixedEvents;
    const offers = read(after, first, { isCanvas });
    assert.deepEqual(kinds(offers), [["change", lab.title, true]]);
    const next = withOffers(first, offers, settings, NOW);
    assert.deepEqual(next.cancelled, [lab]);
    assert.deepEqual(times(next), ["2027-01-08T10:00"]);
    assert.notEqual(next.coreFixedEvents[0].id, lab.id);
    assert.deepEqual(read(after, next, { isCanvas }), []);
    // The same when the student had called it off themselves.
    const calledOff = { ...first, cancelled: [lab], coreFixedEvents: [] };
    assert.deepEqual(withOffers(calledOff, read(after, calledOff, { isCanvas }), settings, NOW), next);

    let saved = startingWeek({ ...next, routineExceptions: {}, settings }, NOW);
    for (const [monday, expected] of [
      ["2026-12-28", ["2026-12-31T13:00", "2027-01-08T10:00"]],
      ["2027-01-04", ["2027-01-07T13:00", "2027-01-08T10:00"]],
    ] as const) {
      const now = Date.parse(at(monday, "07:00"));
      saved = newWeekAfter(saved, now).week;
      assert.deepEqual(times(saved), expected);
      assert.deepEqual(read(after, saved, { isCanvas, now, settings: saved.settings }), []);
    }
  }

  // The date can move again. It is no class of this week, also when the class has that time later on.
  const lab55 = (date: string) => [canvasLab(55, date, "16"), ...byId, canvasLab(59, "20270115", "16")];
  const start = taking(icsText(canvasLab(55, "20261224"), ...byId));
  const away = withOffers(start, read(icsText(...lab55("20270108")), start, { isCanvas: true }), settings, NOW);
  const again = read(icsText(...lab55("20270109")), away, { isCanvas: true });
  assert.deepEqual(kinds(again), [["change", "Organic Lab", true]]);
  const further = withOffers(away, again, settings, NOW);
  assert.deepEqual([further.cancelled, times(further)], [start.coreFixedEvents, ["2027-01-09T10:00"]]);
  assert.equal(further.coreFixedEvents[0].id, away.coreFixedEvents[0].id);

  // Nothing comes back of a class that has no other date, nor of an appointment.
  const once = taking(icsText(canvasLab(55, "20261224")));
  const moved = withOffers(once, read(icsText(canvasLab(55, "20270107")), once, { isCanvas: true }), settings, NOW);
  assert.deepEqual([moved.cancelled, moved.coreFixedEvents.map(({ id }) => id)], [[], once.coreFixedEvents.map(({ id }) => id)]);
  // One that stays in the week has only moved.
  const inWeek = taking(icsText(canvasLab(55, "20261224"), ...byId));
  const friday = withOffers(inWeek, read(icsText(canvasLab(55, "20261225"), ...byId), inWeek, { isCanvas: true }), settings, NOW);
  assert.deepEqual([friday.cancelled, times(friday)], [[], ["2026-12-25T13:00"]]);
});

test("a class that is over for good leaves with its dates that are behind the student, so that no week has it again", () => {
  const dates = ["21", "23", "25", "28", "30"].map((day) => `202612${day}`);
  const daily = (title: string, hour: string, from: number) => dates.map((date, index) =>
    [`UID:event-calendar-event-${from + index}`, `DTSTART:${date}T${hour}0000Z`, "DURATION:PT50M", `SUMMARY:${title}`]);
  const [chem, hist] = [daily("CHEM 101", "15", 10), daily("HIST 20", "17", 20)];
  const first = taking(icsText(...chem, ...hist));
  const canvas = { isCanvas: true };
  const offers = read(icsText(...hist), first, canvas);
  assert.deepEqual(goneIn(offers), [["CHEM 101", "Mon, Wed, Fri 9:00 AM–9:50 AM", false, true]]);
  const left = withOffers(first, offers, settings, NOW);
  assert.deepEqual([...new Set(titlesOf(left.coreFixedEvents))], ["HIST 20"]);

  // One that the student has called off for this week would come back too.
  const [monday, wednesday, ...others] = first.coreFixedEvents;
  assert.deepEqual([monday, wednesday].map(({ title }) => title), ["CHEM 101", "CHEM 101"]);
  const calledOff = { ...first, cancelled: [wednesday], coreFixedEvents: [monday, ...others] };
  assert.deepEqual(goneIn(read(icsText(...hist), calledOff, canvas)), [["CHEM 101", "Mon, Wed, Fri 9:00 AM–9:50 AM", false, true]]);
  const without_ = withOffers(calledOff, read(icsText(...hist), calledOff, canvas), settings, NOW);
  assert.deepEqual([without_.cancelled, titlesOf(without_.coreFixedEvents).includes("CHEM 101")], [[], false]);
  // While the class goes on, there is nothing to say of the one that is called off.
  assert.deepEqual(read(icsText(...hist, chem[0], ...chem.slice(2)), calledOff, canvas), []);

  // The dates that are over stay in the calendar when the rest is deleted. Then they are no news.
  const decisions = decidedAfter([], read(icsText(...chem, ...hist), EMPTY, canvas), NOW);
  const rest = icsText(...hist, chem[0]);
  const over = read(rest, first, canvas);
  assert.deepEqual(goneIn(over), [["CHEM 101", "Mon, Wed, Fri 9:00 AM–9:50 AM", false, true]]);
  const next = withOffers(first, over, settings, NOW);
  assert.deepEqual([...new Set(titlesOf(next.coreFixedEvents))], ["HIST 20"]);
  // Nor is one that nobody has decided about, as when LoadLens has copied the class into this week.
  for (const before of [decisions, []]) {
    const after = read(rest, next, { ...canvas, decisions: decidedAfter(before, over, NOW) });
    assert.deepEqual(kinds(after), [["events", "CHEM 101", false]]);
  }
  // One that has moved is told of as moved.
  const [, , ...earlier] = chem[0];
  const movedMonday = icsText(...hist, [chem[0][0], "DTSTART:20261221T200000Z", ...earlier]);
  assert.deepEqual(kinds(read(movedMonday, first, canvas)), [["change", "CHEM 101", true], ["gone", "CHEM 101", true]]);
  assert.deepEqual(goneIn(read(movedMonday, first, canvas)), [["CHEM 101", "Wed, Fri 9:00 AM–9:50 AM", false, true]]);

  // A class of which only this Thursday is off keeps the Tuesday that was its last. So does any other class.
  const lesson = (id: number, day: string, title: string) =>
    [`UID:event-calendar-event-${id}`, `DTSTART:202612${day}T150000Z`, "DURATION:PT50M", `SUMMARY:${title}`];
  const [tuesday, thursday, nextThursday] = ["22", "24", "31"].map((day, index) => lesson(40 + index, day, "MATH 51"));
  assert.deepEqual(goneIn(read(icsText(tuesday, nextThursday), taking(icsText(tuesday, thursday, nextThursday)), canvas)), [
    ["MATH 51", "Thu 9:00 AM–9:50 AM", true, true],
  ]);
  assert.deepEqual(goneIn(read(icsText(tuesday), taking(icsText(tuesday, lesson(43, "24", "Seminar"))), canvas)), [
    ["Seminar", "Thu 9:00 AM–9:50 AM", false, true],
  ]);

  // A lecture that goes on stays, also one with the name of the lab that is over.
  const lab = [["UID:event-calendar-event-30", "DTSTART:20261224T190000Z", "DURATION:PT1H50M", "SUMMARY:CHEM 101"]];
  const both = taking(icsText(...chem, ...lab));
  assert.deepEqual(goneIn(read(icsText(...chem), both, canvas)), [["CHEM 101", "Thu 1:00 PM–2:50 PM", false, true]]);
});
