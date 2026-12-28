import assert from "node:assert/strict";
import test from "node:test";
import { timesLabel } from "../lib/loadlens/calendar-display.ts";
import { decidedAfter } from "../lib/loadlens/calendar-decisions.ts";
import type { Calendar, ImportedItem } from "../lib/loadlens/calendar-file.ts";
import {
  categoryOf,
  changePlan,
  daysToRead,
  importMessage,
  offersFrom,
  offersIn,
  problemWith,
  withOffers,
  type Offer,
  type WeekItems,
} from "../lib/loadlens/calendar-import.ts";
import { groupBy } from "../lib/loadlens/group-by.ts";
import { newWeekAfter } from "../lib/loadlens/new-week.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import type { FlexibleTask, ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { icsText, LAB, SURVEY, UNDATED } from "./helpers/calendar-import.ts";
import {
  at,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  SUNDAY,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";

const { settings } = week([]);
const NOW = Date.parse(at(TUESDAY, "10:07"));
const NEXT_WEDNESDAY = "2026-12-30";
const EMPTY: WeekItems = { coreFixedEvents: [], drafts: [], tasks: [] };

/** An event that a calendar holds, as the reader returns it. */
function lesson(title: string, date: string, start: string, end: string, changes: { id?: string; isFree?: boolean } = {}) {
  const seriesId = `${title}@school`;
  return {
    kind: "event", id: `${seriesId}/${date}`, seriesId, title, isFree: false, startAt: at(date, start), endAt: at(date, end), ...changes,
  } as const satisfies ImportedItem;
}

function due(title: string, date: string, time = "23:59", kind: "deadline" | "all-day" = "deadline") {
  return { kind, id: `event-assignment-${title}`, title, deadlineAt: at(date, time) } as const satisfies ImportedItem;
}

/** A calendar with these items that says nothing of what it does not hold. */
function calendarOf(...items: ImportedItem[]): Calendar {
  return {
    items, unreadable: 0, entries: new Map(), formerIds: new Map(), id: undefined, hasOwnId: false, isWhole: true,
    span: { startMs: Infinity, endMs: -Infinity },
  };
}

function offersOf(items: ImportedItem[], current: WeekItems = EMPTY, now = NOW) {
  return offersFrom(calendarOf(...items), current, settings, now);
}

/** The week once the student has added the offers as they are ticked at first. */
function importing(items: ImportedItem[], current: WeekItems = EMPTY, now = NOW) {
  return withOffers(current, offersOf(items, current, now).offers, settings, now);
}

/** The task that a draft becomes once the student has said how long it takes. */
function estimated({ id, title, deadlineAt, source }: ImportedTaskDraft, changes: Partial<FlexibleTask> = {}) {
  return task(id, 120, { title, deadlineAt, source, ...changes });
}

const ticked = (offers: Offer[]) => offers.filter(({ isTaken }) => isTaken).map(({ title }) => title);

test("the events of one title in the week are one offer, with its times, a kind and a place that follows it", () => {
  const chemistry = [
    lesson("CHEM 101", MONDAY, "09:00", "09:50"),
    lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"),
    lesson("CHEM 101", FRIDAY, "13:00", "14:50"),
  ];
  const { known, offers } = offersOf([
    lesson("CHEM 101", "2026-12-18", "09:00", "09:50"),
    ...chemistry,
    lesson("Choir", SUNDAY, "18:00", "19:00"),
    lesson("CHEM 101", "2026-12-28", "09:00", "09:50"),
  ]);
  assert.equal(known, 0);
  assert.deepEqual(offers, [
    {
      kind: "events", id: chemistry[0].id, title: "CHEM 101", events: chemistry, category: "class", location: null, isFree: false, isOver: false, overlaps: [], isDecided: false, isSuggested: true, isTaken: true,
    },
    {
      kind: "events", id: `Choir@school/${SUNDAY}`, title: "Choir", events: [lesson("Choir", SUNDAY, "18:00", "19:00")], category: "personal", location: null, isFree: false, isOver: false, overlaps: [], isDecided: false, isSuggested: true, isTaken: true,
    },
  ]);
  assert.equal(timesLabel(chemistry, settings.timezone), "Mon, Wed 9:00 AM–9:50 AM; Fri 1:00 PM–2:50 PM");
});

test("an event that is free, or overlaps the week or an earlier offer, waits for the student's tick", () => {
  const current = { ...EMPTY, coreFixedEvents: [event("Dentist", at(TUESDAY, "14:00"), at(TUESDAY, "15:00"))] };
  const { offers } = offersOf([
    lesson("Lab", MONDAY, "10:00", "12:00"),
    lesson("Seminar", MONDAY, "11:00", "12:30"),
    lesson("Drop-in hour", MONDAY, "12:15", "13:00"),
    lesson("Reading", MONDAY, "16:00", "17:00", { isFree: true }),
    lesson("Shift", TUESDAY, "14:30", "18:00"),
    lesson("Yoga", TUESDAY, "15:00", "16:00"),
  ], current);
  assert.deepEqual(ticked(offers), ["Lab", "Drop-in hour", "Yoga"]);
  const details = offers.map((offer) => offer.kind === "events" ? [offer.title, offer.isFree, offer.overlaps] : []);
  assert.deepEqual(details, [
    ["Lab", false, []],
    ["Seminar", false, ["Lab"]],
    // The seminar is not ticked, so it takes no time.
    ["Drop-in hour", false, []],
    ["Reading", true, []],
    ["Shift", false, ["Dentist"]],
    ["Yoga", false, []],
  ]);
});

test("deadlines are offered from now to the end of next week, and only this week's are ticked", () => {
  const { offers } = offersOf([
    due("Essay", TUESDAY, "10:07"),
    due("Quiz 4", TUESDAY, "10:08"),
    due("Holiday", THURSDAY, "23:59", "all-day"),
    due("Problem set", SUNDAY),
    due("Lab report", NEXT_WEDNESDAY),
    due("Portfolio", "2027-01-03"),
    due("Final paper", "2027-01-04", "00:00"),
  ]);
  assert.deepEqual(offers.map(({ kind, title }) => [kind, title]), [
    ["deadline", "Quiz 4"],
    ["all-day", "Holiday"],
    ["deadline", "Problem set"],
    ["deadline", "Lab report"],
    ["deadline", "Portfolio"],
  ]);
  assert.deepEqual(ticked(offers), ["Quiz 4", "Problem set"]);

  // Before the week begins, a deadline that comes before it leaves no time to plan.
  const early = offersOf([due("Reading", MONDAY, "08:00"), due("Survey", MONDAY, "09:00")], EMPTY, Date.parse(at("2026-12-20", "22:00")));
  assert.deepEqual(early.offers.map(({ title }) => title), ["Survey"]);
});

test("what the student takes becomes fixed events and drafts that say where they came from", () => {
  const items = [
    lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"),
    lesson("CHEM 101", FRIDAY, "09:00", "09:50"),
    lesson("Shift at the library", THURSDAY, "16:00", "20:00"),
    due("Problem set", FRIDAY),
    due("Lab report", NEXT_WEDNESDAY),
  ];
  const current = { ...EMPTY, tasks: [task(`imported-${NOW}`, 60)] };
  const offers = offersOf(items, current).offers.map((offer): Offer =>
    offer.title === "CHEM 101" && offer.kind === "events" ? { ...offer, category: "class", location: "online" } : offer);
  const next = withOffers(current, offers, settings, NOW);
  assert.deepEqual(next.coreFixedEvents, [
    {
      id: `imported-${NOW + 1}`,
      title: "CHEM 101",
      startAt: at(WEDNESDAY, "09:00"),
      endAt: at(WEDNESDAY, "09:50"),
      category: "class",
      location: "online",
      source: {
        kind: "calendar",
        label: "Calendar",
        externalId: `CHEM 101@school/${WEDNESDAY}`,
        externalTime: `${at(WEDNESDAY, "09:00")}/${at(WEDNESDAY, "09:50")}`,
      },
    },
    {
      id: `imported-${NOW + 2}`,
      title: "CHEM 101",
      startAt: at(FRIDAY, "09:00"),
      endAt: at(FRIDAY, "09:50"),
      category: "class",
      location: "online",
      source: {
        kind: "calendar",
        label: "Calendar",
        externalId: `CHEM 101@school/${FRIDAY}`,
        externalTime: `${at(FRIDAY, "09:00")}/${at(FRIDAY, "09:50")}`,
      },
    },
    {
      id: `imported-${NOW + 3}`,
      title: "Shift at the library",
      startAt: at(THURSDAY, "16:00"),
      endAt: at(THURSDAY, "20:00"),
      category: "work",
      // A shift on campus would bring two commutes with it.
      location: "off-campus",
      source: {
        kind: "calendar",
        label: "Calendar",
        externalId: `Shift at the library@school/${THURSDAY}`,
        externalTime: `${at(THURSDAY, "16:00")}/${at(THURSDAY, "20:00")}`,
      },
    },
  ]);
  assert.deepEqual(next.drafts, [{
    id: `imported-${NOW + 4}`,
    title: "Problem set",
    deadlineAt: at(FRIDAY, "23:59"),
    confirmationState: "estimate-needed",
    source: {
      kind: "calendar",
      label: "Calendar",
      externalId: "event-assignment-Problem set",
      externalTime: at(FRIDAY, "23:59"),
    },
  }]);
  assert.deepEqual(next.tasks, current.tasks);
});

test("a deadline alone leaves the plan as it is, since a draft is in no plan", () => {
  const items = [lesson("Choir", THURSDAY, "18:00", "19:00"), due("Survey", FRIDAY)];
  const plans = (offers: Offer[], kinds: string[]) =>
    changePlan(offers.map((offer) => ({ ...offer, isTaken: kinds.includes(offer.kind) })));
  const { offers } = offersOf(items);
  assert.equal(plans(offers, ["deadline"]), false);
  assert.equal(plans(offers, ["events"]), true);

  const { coreFixedEvents, drafts } = importing(items);
  const moved = [due("Survey", SUNDAY)];
  assert.equal(plans(offersOf(moved, { coreFixedEvents, drafts, tasks: [] }).offers, ["change"]), false);
  const tasks = drafts.map((draft) => estimated(draft));
  assert.equal(plans(offersOf(moved, { coreFixedEvents, drafts: [], tasks }).offers, ["change"]), true);
});

test("an import says how much it has added and moved, and nothing of what the student left out", () => {
  const messageOn = (items: ImportedItem[], current = EMPTY) => importMessage(offersOf(items, current).offers);
  const lab = lesson("Organic Lab", THURSDAY, "13:00", "15:50");
  const classes = [lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"), lesson("CHEM 101", FRIDAY, "09:00", "09:50")];
  const holiday = due("Christmas Day", FRIDAY, "23:59", "all-day");
  assert.equal(messageOn([lab]), "LoadLens added 1 event.");
  assert.equal(messageOn([...classes, lab, due("Survey", FRIDAY), holiday]), "LoadLens added 3 events and 1 deadline.");

  const current = importing([...classes, due("Survey", FRIDAY)]);
  const moved = [lesson("CHEM 101", WEDNESDAY, "10:00", "10:50"), due("Survey", SATURDAY)];
  assert.equal(messageOn(moved, current), "LoadLens moved 1 event and 1 deadline.");
  assert.equal(messageOn([...moved, due("Essay", FRIDAY), due("Reading", FRIDAY)], current),
    "LoadLens added 2 deadlines, and moved 1 event and 1 deadline.");
});

test("reading the same calendar again offers nothing twice, whatever the student has changed since", () => {
  const items = [
    lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"),
    lesson("Choir", THURSDAY, "18:00", "19:00"),
    due("Problem set", FRIDAY),
    due("Survey", SUNDAY),
  ];
  const first = importing(items);
  const [chemistry, choir] = first.coreFixedEvents;
  const [problemSet, survey] = first.drafts;
  const current = {
    coreFixedEvents: [
      { ...chemistry, startAt: at(WEDNESDAY, "10:00"), endAt: at(WEDNESDAY, "10:50") },
      { ...choir, title: "Choir practice" },
    ],
    drafts: [survey],
    // The student said how long the problem set takes and gave it an earlier deadline.
    tasks: [estimated(problemSet, { deadlineAt: at(THURSDAY, "12:00") })],
  };
  assert.deepEqual(offersOf(items, current), { known: 4, offers: [] });

  // A move that the student has already made by hand is no news either.
  const moved = lesson("CHEM 101", WEDNESDAY, "10:00", "10:50");
  assert.deepEqual(offersOf([moved], current), { known: 1, offers: [] });
});

test("an entry that the student typed in at the same time counts as known", () => {
  const typed = event("Choir", at(THURSDAY, "18:00"), at(THURSDAY, "19:00"));
  const current = { ...EMPTY, coreFixedEvents: [typed], tasks: [task("Survey", 30, { deadlineAt: at(FRIDAY, "12:00") })] };
  const items = [lesson("Choir", THURSDAY, "18:00", "19:00"), due("Survey", FRIDAY, "12:00")];
  assert.deepEqual(offersOf(items, current), { known: 2, offers: [] });

  const moved = [lesson("Choir", THURSDAY, "19:00", "20:00"), due("Survey", FRIDAY, "13:00")];
  assert.deepEqual(offersOf(moved, current).offers.map(({ kind, title }) => [kind, title]), [
    ["events", "Choir"],
    ["deadline", "Survey"],
  ]);
});

test("a time that changed in the calendar since the import is offered as a change, and only the time changes", () => {
  const first = importing([
    lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"),
    lesson("Lab", THURSDAY, "09:00", "11:00"),
    due("Problem set", WEDNESDAY),
    due("Survey", FRIDAY),
  ]);
  const [chemistry, lab] = first.coreFixedEvents;
  const [problemSet, survey] = first.drafts;
  const renamed = { ...chemistry, title: "Chemistry", category: "meeting" as const };
  const homework = estimated(problemSet);
  const current = { coreFixedEvents: [renamed, lab], drafts: [survey], tasks: [homework] };

  const again = [
    lesson("CHEM 101", WEDNESDAY, "13:00", "13:50"),
    { ...lesson("Lab", THURSDAY, "09:00", "11:00"), startAt: at(FRIDAY, "09:00"), endAt: at(FRIDAY, "11:00") },
    // An hour in the place of the chemistry class, which moves.
    lesson("Tutoring", WEDNESDAY, "09:00", "09:45"),
    due("Problem set", NEXT_WEDNESDAY),
    due("Survey", "2027-01-20"),
  ];
  const { known, offers } = offersOf(again, current);
  assert.equal(known, 0);
  assert.deepEqual(offers.map(({ isTaken, kind, title }) => [kind, title, isTaken]), [
    ["change", "Chemistry", true],
    ["change", "Lab", true],
    ["change", "Problem set", true],
    ["change", "Survey", true],
    ["events", "Tutoring", true],
  ]);

  const next = withOffers(current, offers.filter(({ title }) => title !== "Lab"), settings, NOW);
  assert.deepEqual(next.coreFixedEvents.slice(0, 2), [
    {
      ...renamed,
      startAt: at(WEDNESDAY, "13:00"),
      endAt: at(WEDNESDAY, "13:50"),
      source: { ...renamed.source, externalTime: `${at(WEDNESDAY, "13:00")}/${at(WEDNESDAY, "13:50")}` },
    },
    lab,
  ]);
  assert.deepEqual(next.tasks, [
    { ...homework, deadlineAt: at(NEXT_WEDNESDAY, "23:59"), source: { ...homework.source, externalTime: at(NEXT_WEDNESDAY, "23:59") } },
  ]);
  assert.deepEqual(next.drafts, [
    { ...survey, deadlineAt: at("2027-01-20", "23:59"), source: { ...survey.source, externalTime: at("2027-01-20", "23:59") } },
  ]);
  assert.deepEqual(ticked(offersOf(again, next).offers), ["Lab"]);
});

test("a cancelled class is known to its calendar, and takes place again once the calendar has moved it", () => {
  const [chemistry] = importing([lesson("CHEM 101", WEDNESDAY, "09:00", "09:50")]).coreFixedEvents;
  const current: WeekItems = { ...EMPTY, cancelled: [chemistry] };
  assert.deepEqual(offersOf([lesson("CHEM 101", WEDNESDAY, "09:00", "09:50")], current), { known: 1, offers: [] });

  const { offers } = offersOf([lesson("CHEM 101", WEDNESDAY, "13:00", "13:50"), lesson("Lab", THURSDAY, "09:00", "11:00")], current);
  assert.deepEqual(offers.map(({ isTaken, kind }) => [kind, isTaken]), [["change", true], ["events", true]]);
  const next = withOffers(current, offers, settings, NOW);
  assert.deepEqual(next.cancelled, []);
  assert.deepEqual(next.coreFixedEvents.map(({ startAt, title }) => [title, startAt]), [
    ["CHEM 101", at(WEDNESDAY, "13:00")],
    ["Lab", at(THURSDAY, "09:00")],
  ]);
  // It keeps its id, so nothing else of the same minute has that.
  const [again, lab] = next.coreFixedEvents;
  assert.equal(again.id, chemistry.id);
  assert.notEqual(lab.id, chemistry.id);

  const withoutTheMove = withOffers(current, offers.slice(1), settings, NOW);
  assert.deepEqual(withoutTheMove.cancelled, [chemistry]);
  assert.notEqual(withoutTheMove.coreFixedEvents[0].id, chemistry.id);
});

test("what the student left out or deleted is offered without a tick, until the calendar moves it", () => {
  const classes = [lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"), lesson("CHEM 101", FRIDAY, "09:00", "09:50")];
  const items = [
    ...classes,
    lesson("Choir", THURSDAY, "18:00", "19:00"),
    lesson("Reading", THURSDAY, "20:00", "21:00", { isFree: true }),
    due("Problem set", FRIDAY),
    due("Lab report", NEXT_WEDNESDAY),
    due("Holiday", FRIDAY, "23:59", "all-day"),
  ];
  // The student leaves out the choir and takes the reading, which their calendar shows as free.
  const changes: Record<string, boolean> = { Choir: false, Reading: true };
  const first = offersOf(items).offers.map((offer) => ({ ...offer, isTaken: changes[offer.title] ?? offer.isTaken }));
  const decided = decidedAfter([], first, NOW);
  const { coreFixedEvents: [, friday] } = withOffers(EMPTY, first, settings, NOW);
  // Only Friday's class is still there. They have deleted the rest since.
  const current = { ...EMPTY, coreFixedEvents: [friday] };
  const again = (changed: ImportedItem[]) => {
    const { offers } = offersFrom(calendarOf(...changed), current, settings, NOW, { decided: new Set(decided) });
    return offers.map((offer) => [offer.title, offer.isTaken, offer.isDecided]);
  };
  assert.deepEqual(again(items), [
    ["CHEM 101", false, true],
    ["Choir", false, true],
    ["Reading", false, true],
    ["Problem set", false, true],
    // These two began without a tick and stayed so, which decides nothing.
    ["Lab report", false, false],
    ["Holiday", false, false],
  ]);

  // Another date of the class is a choice of its own, and a moved item is a new one.
  const changed = [
    ...classes,
    lesson("CHEM 101", THURSDAY, "09:00", "09:50"),
    lesson("Choir", THURSDAY, "19:00", "20:00"),
    due("Problem set", SUNDAY),
  ];
  assert.deepEqual(again(changed), [
    ["CHEM 101", false, true],
    ["CHEM 101", true, false],
    ["Choir", true, false],
    ["Problem set", true, false],
  ]);
  assert.deepEqual(ticked(offersOf(items).offers), ["CHEM 101", "Choir", "Problem set"]);
});

test("a move that the student did not take is offered again without a tick", () => {
  const { coreFixedEvents } = importing([lesson("Choir", THURSDAY, "18:00", "19:00")]);
  const current = { ...EMPTY, coreFixedEvents };
  const moved = [lesson("Choir", THURSDAY, "19:00", "20:00")];
  const left = offersOf(moved, current).offers.map((offer) => ({ ...offer, isTaken: false }));
  const decided = new Set(decidedAfter([], left, NOW));
  const [again] = offersFrom(calendarOf(...moved), current, settings, NOW, { decided }).offers;
  assert.deepEqual([again.kind, again.isTaken, again.isDecided], ["change", false, true]);
  const [later] = offersFrom(calendarOf(lesson("Choir", THURSDAY, "20:00", "21:00")), current, settings, NOW, { decided }).offers;
  assert.deepEqual([later.kind, later.isTaken, later.isDecided], ["change", true, false]);
});

test("a decision is kept until a week after its time, so for as long as its week is on screen", () => {
  const monday = Date.parse(at(MONDAY, "09:50"));
  const offers = [lesson("CHEM 101", MONDAY, "09:00", "09:50"), due("Survey", SUNDAY)]
    .flatMap((item) => offersOf([item], EMPTY, monday).offers);
  const decided = decidedAfter([], offers, monday);
  assert.equal(decided.length, 2);
  const endOfWeek = Date.parse(at(SUNDAY, "23:59"));
  assert.deepEqual(decidedAfter(decided, offers, endOfWeek), decided);
  assert.deepEqual(decidedAfter(decided, [], monday + 7 * 24 * 60 * 60_000), [decided[1]]);
});

test("only so many decisions are kept as a saved week has room for, the latest ones", () => {
  const earlier = Array.from({ length: 500 }, (_, index) => `${at(FRIDAY, "12:00")} earlier-${index}`);
  const { offers } = offersOf([due("Survey", SUNDAY)]);
  const [survey] = decidedAfter([], offers, NOW);
  assert.deepEqual(decidedAfter(earlier, offers, NOW), [...earlier.slice(1), survey]);
});

test("a calendar is read for the week on screen, and the student's decisions are about Canvas only", () => {
  const text = icsText(LAB, SURVEY, UNDATED);
  const target = { current: EMPTY, decisions: [], settings };
  const first = offersIn(text, true, target, NOW);
  assert.ok(first);
  const shown = ({ offers }: { offers: Offer[] }) => offers.map(({ isTaken, title }) => [title, isTaken]);
  assert.deepEqual(shown(first), [["Organic Lab", true], ["Course survey", true]]);
  assert.deepEqual([first.isCanvas, first.known, first.unreadable], [true, 0, 1]);

  const decisions = decidedAfter([], first.offers.slice(1), NOW);
  const read = (isCanvas: boolean) => offersIn(text, isCanvas, { ...target, decisions }, NOW);
  assert.deepEqual(shown(read(true) ?? assert.fail()), [["Organic Lab", true], ["Course survey", false]]);
  assert.deepEqual(shown(read(false) ?? assert.fail()), shown(first));

  const { drafts } = withOffers(EMPTY, first.offers, settings, NOW);
  const again = offersIn(text, true, { ...target, current: { ...EMPTY, drafts } }, NOW);
  assert.deepEqual([again?.known, again?.offers.map(({ title }) => title)], [1, ["Organic Lab"]]);
  assert.equal(offersIn("<!DOCTYPE html>", true, target, NOW), null);
});

test("a deadline that moves before the time a task may start opens the whole week to it", () => {
  const [draft] = importing([due("Problem set", SUNDAY)]).drafts;
  const late = estimated(draft, { earliestStartAt: at(FRIDAY, "12:00") });
  const current = { ...EMPTY, tasks: [late] };
  const move = (date: string, time: string) => importing([due("Problem set", date, time)], current).tasks[0];
  assert.equal(move(FRIDAY, "12:15").earliestStartAt, at(FRIDAY, "12:00"));
  assert.equal(move(FRIDAY, "12:00").earliestStartAt, settings.horizonStartAt);
  // One that has passed by now changes nothing.
  assert.equal(move(TUESDAY, "09:00"), late);
});

test("a deadline whose task is in the other week is known, until it comes before that week", () => {
  const nextSettings = {
    ...settings, horizonStartAt: at("2026-12-28", "08:00"), horizonEndAt: at("2027-01-03", "21:00"),
  };
  const [draft] = importing([due("Problem set", SUNDAY)]).drafts;
  const problemSet = estimated(draft, { deadlineAt: at(NEXT_WEDNESDAY, "23:59") });
  const offered = (item: ImportedItem, shown: typeof settings, otherWeek: { settings: typeof settings; tasks: FlexibleTask[] }) => {
    const { known, offers } = offersFrom(calendarOf(item), EMPTY, shown, NOW, { otherWeek });
    return [known, offers.map(({ isTaken, kind }) => [kind, isTaken])];
  };

  // It is planned next week, and this week is on screen.
  const nextWeek = { settings: nextSettings, tasks: [problemSet] };
  assert.deepEqual(offered(due("Problem set", NEXT_WEDNESDAY), settings, nextWeek), [1, []]);
  assert.deepEqual(offered(due("Problem set", "2027-01-02"), settings, nextWeek), [1, []]);
  assert.deepEqual(offered(due("Problem set", SATURDAY), settings, nextWeek), [0, [["deadline", true]]]);
  assert.deepEqual(offered(due("Lab report", SATURDAY), settings, nextWeek), [0, [["deadline", true]]]);

  // It is planned this week, in time for any deadline that next week shows.
  const thisWeek = { settings, tasks: [problemSet] };
  assert.deepEqual(offered(due("Problem set", NEXT_WEDNESDAY), nextSettings, thisWeek), [1, []]);
  assert.deepEqual(offered(due("Problem set", "2026-12-28"), nextSettings, thisWeek), [1, []]);
  // An event of the same name takes place in the week on screen, and only there.
  assert.deepEqual(
    offered(lesson("Problem set", NEXT_WEDNESDAY, "10:00", "11:00"), nextSettings, thisWeek),
    [0, [["events", true]]],
  );
});

test("a class that came along into a new week is known there, and still follows its calendar", () => {
  const imported = importing([
    { ...lesson("CHEM 101", MONDAY, "09:00", "09:50"), id: `CHEM 101@school/${MONDAY}/2` },
    lesson("CHEM 101", WEDNESDAY, "09:00", "09:50"),
  ], EMPTY, Date.parse(at(MONDAY, "08:00")));
  const [monday, wednesday] = imported.coreFixedEvents;
  // The student goes to another section on Wednesdays.
  const attended = { ...wednesday, startAt: at(WEDNESDAY, "11:00"), endAt: at(WEDNESDAY, "11:50") };
  const saved = startingWeek({ ...EMPTY, coreFixedEvents: [monday, attended], routineExceptions: {}, settings }, NOW);
  const later = Date.parse(at("2026-12-28", "07:00"));
  const { week: next } = newWeekAfter(saved, later);
  const again = (start: string, end: string) => offersFrom(calendarOf(
    { ...lesson("CHEM 101", "2026-12-28", start, end), id: "CHEM 101@school/2026-12-28/2" },
    lesson("CHEM 101", NEXT_WEDNESDAY, "09:00", "09:50"),
  ), next, next.settings, later);
  assert.deepEqual(again("09:00", "09:50"), { known: 2, offers: [] });
  assert.deepEqual(again("10:00", "10:50").offers.map(({ kind }) => kind), ["change"]);
});

test("a deadline names work from a syllabus or by hand that may be the same, and keeps its tick", () => {
  const fromSyllabus: ImportedTaskDraft = {
    id: "imported-1",
    title: "Problem set 9 [CHEM 101]",
    deadlineAt: at(FRIDAY, "17:00"),
    source: { kind: "syllabus", label: "Syllabus" },
    confirmationState: "estimate-needed",
  };
  const byHand = task("Survey about dining", 60, { deadlineAt: at(FRIDAY, "12:00") });
  const imported = importing([due("Lab report 9 [CHEM 101]", FRIDAY)]).drafts;
  const { offers } = offersOf([
    due("HW 9 [CHEM-101-002]", FRIDAY),
    due("HW 9 [CHEM-101-002]", THURSDAY),
    due("HW 9 [PHYS 201]", FRIDAY),
    due("Survey", FRIDAY),
    // Only another entry of the calendar shares a word with this one.
    due("Outline of a report [CHEM 101]", FRIDAY),
  ], { ...EMPTY, drafts: [fromSyllabus, ...imported], tasks: [byHand] });
  assert.deepEqual(offers.map((offer) => "double" in offer && [offer.title, offer.double, offer.isTaken]), [
    ["HW 9 [CHEM-101-002]", "Problem set 9 [CHEM 101]", true],
    ["HW 9 [CHEM-101-002]", null, true],
    ["HW 9 [PHYS 201]", null, true],
    ["Survey", "Survey about dining", true],
    ["Outline of a report [CHEM 101]", null, true],
  ]);
});

test("the kind of an event is guessed from its title", () => {
  const guesses = Object.fromEntries(groupBy([
    "CHEM 101", "CS 61A Discussion", "Intro to Law [LAW-2210]", "Lecture: Cells", "Bio lab", "Seminar",
    "Midterm exam", "CHEM 101 Final", "Quiz 3", "Math test",
    "Work", "Work: front desk", "Closing shift",
    "Group meeting", "Office hours with Dr. Lee", "Advising appointment",
    "Flight to Denver", "Train home",
    "Workout", "Homework night", "Group work", "Dentist", "Lunch with Sam", "Laboratory tour",
  ], categoryOf));
  assert.deepEqual(guesses, {
    class: ["CHEM 101", "CS 61A Discussion", "Intro to Law [LAW-2210]", "Lecture: Cells", "Bio lab", "Seminar"],
    exam: ["Midterm exam", "CHEM 101 Final", "Quiz 3", "Math test"],
    work: ["Work", "Work: front desk", "Closing shift"],
    meeting: ["Group meeting", "Office hours with Dr. Lee", "Advising appointment"],
    travel: ["Flight to Denver", "Train home"],
    personal: ["Workout", "Homework night", "Group work", "Dentist", "Lunch with Sam", "Laboratory tour"],
  });
});

test("the student is told when nothing is ticked, and when a week would hold too much", () => {
  const clock = (index: number) => `${String(7 + Math.floor(index / 4)).padStart(2, "0")}:${String((index % 4) * 15).padStart(2, "0")}`;
  const reminders = (count: number) => Array.from({ length: count }, (_, index) =>
    lesson("Reminder", [WEDNESDAY, THURSDAY][Math.floor(index / 60)], clock(index % 60), clock((index % 60) + 1), { id: `reminder-${index}` }));
  const problem = (items: ImportedItem[], current = EMPTY, change = (offer: Offer): Offer => offer) =>
    problemWith(current, offersOf(items, current).offers.map(change), settings, NOW);

  assert.equal(problem([lesson("Choir", THURSDAY, "18:00", "19:00")]), null);
  assert.match(problem([lesson("Choir", THURSDAY, "18:00", "19:00")], EMPTY, (offer) => ({ ...offer, isTaken: false }))!, /^Tick /);
  assert.equal(problem(reminders(100)), null);
  assert.match(problem(reminders(101))!, /101 events and tasks.* at most 100/);
  // Deadlines wait outside the week, and have a limit of their own.
  const surveys = (count: number) => Array.from({ length: count }, (_, index) => due(`Survey ${index}`, FRIDAY));
  assert.equal(problem([...reminders(100), ...surveys(100)]), null);
  assert.match(problem(surveys(101))!, /101 deadlines without an estimate.* at most 100/);

  // A change adds nothing, so it is possible in a week that the student has overfilled by hand.
  const imported = importing(reminders(100));
  const full = { ...imported, tasks: [task("Reading", 60)] };
  const [first, ...rest] = reminders(100);
  const moved = { ...first, endAt: at(WEDNESDAY, "07:10") };
  assert.equal(problem([moved, ...rest], full), null);
  assert.equal(problem([moved, ...rest, due("Survey", FRIDAY)], full), null);
  assert.match(problem([moved, ...rest, lesson("Choir", THURSDAY, "18:00", "19:00")], full)!, /102 events and tasks/);
  // What is cancelled can be put back, so it takes up room.
  const [lecture, ...others] = imported.coreFixedEvents;
  const cancelled = { ...imported, cancelled: [lecture], coreFixedEvents: others };
  assert.match(problem([lesson("Choir", THURSDAY, "18:00", "19:00")], cancelled)!, /101 events and tasks/);
});

test("the calendar is read from the week's Monday, and a year ahead to find what has moved", () => {
  assert.deepEqual(daysToRead(settings), { from: MONDAY, seriesTo: "2027-01-31", to: "2027-12-28", timeZone: "America/Chicago" });
});
