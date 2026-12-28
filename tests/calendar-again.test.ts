import assert from "node:assert/strict";
import test from "node:test";
import { decidedAfter } from "../lib/loadlens/calendar-decisions.ts";
import { withOffers, type Offer, type WeekItems } from "../lib/loadlens/calendar-import.ts";
import { newWeekAfter, savedWithNext, weekAhead, withSameRepeats } from "../lib/loadlens/new-week.ts";
import type { WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import type { ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { withCancelled, withPutBack } from "../lib/loadlens/week-events.ts";
import { icsText, SURVEY } from "./helpers/calendar-import.ts";
import { canvasLab, EMPTY, goneIn, kinds, NOW, read, school, settings, startsIn, taking, titlesOf } from "./helpers/calendar-offers.ts";
import { at, task, WEDNESDAY } from "./helpers/december-week.ts";

// What becomes of a week when its calendar is read again and again, and how one
// calendar is told from another that looks alike.

const canvas = { isCanvas: true };
const morningOf = (date: string) => Date.parse(at(date, "07:10"));
/** The Mondays of the three weeks after. */
const LATER_WEEKS = ["2026-12-28", "2027-01-04", "2027-01-11"];

/** A lecture of 50 minutes at 9 AM, as a calendar has it that gives each date an id of its own. */
const lecture = (id: number, date: string, title = "CHEM 101 lecture") =>
  [`UID:lesson-${id}@timetable`, `DTSTART:${date}T150000Z`, "DURATION:PT50M", `SUMMARY:${title}`];

/** A deadline at the end of a day, as Canvas writes it. */
const due = (id: number | string, date: string, title: string) =>
  [`UID:event-assignment-${id}`, `DTSTART;VALUE=DATE:${date}`, `SUMMARY:${title}`];

/** Something else of the week, by which LoadLens knows that it is the same calendar. */
const ESSAY = due(1, "20261226", "Essay");

/** The task that a draft becomes once the student has said how long it takes. */
const estimated = ({ deadlineAt, id, source, title }: ImportedTaskDraft, minutes: number, name = title) =>
  task(id, minutes, { deadlineAt, source, title: name });

/** The planner with these items, in the week that it opens on. */
const planner = (items: WeekItems) => startingWeek({ ...items, routineExceptions: {}, settings }, NOW);

/** What the planner saves once the student has taken this from their Canvas calendar, with the ticks as they are at first. */
function updated(saved: WeeklyPlannerSnapshot, text: string, now: number): WeeklyPlannerSnapshot {
  const offers = read(text, saved, { ...canvas, decisions: saved.calendarDecisions, now, settings: saved.settings });
  const items = withOffers(saved, offers, saved.settings, now);
  const nextWeek = saved.nextWeek && withSameRepeats(saved.nextWeek, { after: items, before: saved }, now)?.week;
  return {
    ...saved, ...items, ...(nextWeek && { nextWeek }), calendarDecisions: decidedAfter(saved.calendarDecisions ?? [], offers, now),
  };
}

const newsIn = (saved: WeeklyPlannerSnapshot, text: string, now: number) =>
  read(text, saved, { ...canvas, decisions: saved.calendarDecisions, now, settings: saved.settings });

test("of two deadlines with one name, each follows its own entry", () => {
  const response = (id: number, date: string) => due(id, date, "Reading response [HIST 20]");
  const [first, second] = taking(icsText(response(10, "20261223"), response(11, "20261225"))).drafts;
  const current = { ...EMPTY, tasks: [estimated(first, 60), estimated(second, 300)] };
  const work = ({ tasks }: WeekItems) => tasks.map(({ deadlineAt, estimatedMinutes }) => [estimatedMinutes, deadlineAt.slice(0, 10)]);

  for (const [one, other] of [["2026-12-25", "2026-12-27"], ["2026-12-25", "2026-12-30"], ["2026-12-24", "2026-12-23"], ["2026-12-25", "2026-12-23"]]) {
    const text = icsText(response(10, one.replaceAll("-", "")), response(11, other.replaceAll("-", "")));
    const next = taking(text, current, canvas);
    assert.deepEqual(work(next), [[60, one], [300, other]]);
    assert.deepEqual(read(text, next, canvas), []);
  }
  // Also when the other one is gone, or its work waits in the week that is planned beside this one.
  const alone = icsText(response(10, "20261225"));
  assert.deepEqual(kinds(read(alone, current, canvas)), [["change", first.title, true], ["gone", first.title, true]]);
  assert.deepEqual(work(taking(alone, current, canvas)), [[60, "2026-12-25"]]);
  const otherWeek = { settings: { ...settings, horizonStartAt: at("2026-12-28", "08:00") }, tasks: [
    estimated({ ...second, deadlineAt: at("2026-12-30", "23:59"), source: { ...second.source, externalTime: at("2026-12-30", "23:59") } }, 300),
  ] };
  const both = icsText(response(11, "20270102"), response(12, "20261230"));
  const [beside, ...more] = read(both, EMPTY, { ...canvas, otherWeek });
  assert.deepEqual([beside.kind === "deadline" && beside.item.deadlineAt, more], [at("2026-12-30", "23:59"), []]);
  // A new one can take the date that the other had. When the other is there no longer, it is that work.
  const three = icsText(response(10, "20261223"), response(11, "20261227"), response(12, "20261225"));
  assert.deepEqual(kinds(read(three, current, canvas)), [["change", first.title, true], ["deadline", first.title, true]]);
  assert.deepEqual(work(taking(three, current, canvas)), [[60, "2026-12-23"], [300, "2026-12-27"]]);
  const cancelledOne = [...response(11, "20261225"), "STATUS:CANCELLED"];
  assert.deepEqual(read(icsText(response(10, "20261223"), cancelledOne, response(12, "20261225")), current, canvas), []);

  // One that the student has typed in is the calendar's, as long as that has no other of this name.
  const typed = { ...EMPTY, tasks: [task("typed", 60, { deadlineAt: first.deadlineAt, title: first.title })] };
  assert.deepEqual(read(icsText(response(10, "20261223")), typed, canvas), []);
  // Two entries that share a UID are told apart by their names, whichever comes first.
  const shared = (date: string, title: string) => ["UID:work@school", `DTSTART:${date}T230000Z`, `SUMMARY:${title}`];
  const essayAndQuiz = taking(school(shared("20261223", "Essay"), shared("20261225", "Quiz"), SURVEY));
  assert.deepEqual(kinds(read(school(shared("20261225", "Quiz"), SURVEY), essayAndQuiz)), [["gone", "Essay", true]]);
});

test("a deadline for a section that came in under its own UID is known all the same", () => {
  // Before LoadLens read which assignment an entry is for, it kept the UID that Canvas gives a section's.
  const section = (id: number, date: string, title: string) => [
    `UID:event-assignment-override-${id}`,
    `DTSTART;VALUE=DATE:${date}`,
    `SUMMARY:${title} (Section 2) [CHEM 101]`,
    `URL;VALUE=URI:https://canvas.example.edu/calendar?include_contexts=course_1&month=12&year=2026#assignment_${id + 900}`,
  ];
  const others = [section(2, "20261226", "Worksheet"), section(3, "20261226", "Survey"), canvasLab(55, "20261224")];
  const text = icsText(section(1, "20261225", "Lab report"), ...others);
  const asBefore = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(/event-assignment-90(\d)/g, "event-assignment-override-$1"));

  // The student gave one an estimate and a name of their own, deleted one and left one out.
  const offers = read(text, EMPTY, canvas).map((offer) => ({ ...offer, isTaken: !offer.title.startsWith("Survey") }));
  const decisions = asBefore(decidedAfter([], offers, NOW));
  const { coreFixedEvents, drafts: [report] } = asBefore(withOffers(EMPTY, offers, settings, NOW));
  assert.equal(report.source.externalId, "event-assignment-override-1");
  const current = { ...EMPTY, coreFixedEvents, tasks: [estimated(report, 180, "Report on the lab")] };
  const look = (events: string, week: WeekItems = current, decided = decisions) => read(events, week, { ...canvas, decisions: decided });
  const leftOut = [["deadline", "Worksheet (Section 2) [CHEM 101]", false], ["deadline", "Survey (Section 2) [CHEM 101]", false]];
  assert.deepEqual(kinds(look(text)), leftOut);
  // In the week that is planned beside the one on screen too.
  const otherWeek = { settings: { ...settings, horizonStartAt: at("2026-12-24", "08:00") }, tasks: current.tasks };
  assert.deepEqual(kinds(read(text, { ...EMPTY, coreFixedEvents }, { ...canvas, decisions, otherWeek })), leftOut);

  // The teacher moves it. From then on it has the id of its assignment.
  const moved = icsText(section(1, "20261227", "Lab report"), ...others);
  assert.deepEqual(kinds(look(moved)), [["change", "Report on the lab", true], ...leftOut]);
  const [{ deadlineAt, source }] = withOffers(current, look(moved), settings, NOW).tasks;
  assert.deepEqual([deadlineAt, source.externalId], [at("2026-12-27", "23:59"), "event-assignment-901"]);

  // The teacher deletes it. The student keeps it, or lets it go until the calendar has it again.
  const without = icsText(...others);
  const gone = look(without);
  assert.deepEqual(kinds(gone), [["gone", "Report on the lab", true], ...leftOut]);
  const kept = asBefore(decidedAfter(decisions, gone.map((offer) => ({ ...offer, isTaken: false })), NOW));
  assert.deepEqual(kinds(look(without, current, kept)), [["gone", "Report on the lab", false], ...leftOut]);
  assert.deepEqual(kinds(look(text, { ...EMPTY, coreFixedEvents }, decidedAfter(decisions, gone, NOW))), [
    ["deadline", "Lab report (Section 2) [CHEM 101]", true],
    ...leftOut,
  ]);
});

test("what a calendar moves and moves back is news both times", () => {
  const essay = (date: string) => due(7, date, "Essay");
  const usual = icsText(canvasLab(55, "20261224"), essay("20261224"));
  const other = icsText(canvasLab(55, "20261225"), essay("20261226"));
  let saved = updated(planner(EMPTY), usual, NOW);
  for (const text of [other, usual, other]) {
    assert.deepEqual(kinds(newsIn(saved, text, NOW)).sort(), [["change", "Essay", true], ["change", "Organic Lab", true]]);
    saved = updated(saved, text, NOW);
    assert.deepEqual(newsIn(saved, text, NOW), []);
  }
  // A move that the student leaves out stays without a tick.
  const left = newsIn(saved, usual, NOW).map((offer) => ({ ...offer, isTaken: false }));
  const calendarDecisions = decidedAfter(saved.calendarDecisions ?? [], left, NOW);
  assert.deepEqual(newsIn({ ...saved, calendarDecisions }, usual, NOW).map(({ isTaken }) => isTaken), [false, false]);
  // It says nothing about what they have deleted, which stays out at the time that it had.
  const deleted = { ...saved, calendarDecisions, coreFixedEvents: [], drafts: [] };
  assert.deepEqual(newsIn(deleted, other, NOW).map(({ isTaken }) => isTaken), [false, false]);
});

test("a class that is put off onto a time of its own is there once in every week after", () => {
  const thursdays = ["20261224", "20261231", "20270107", "20270114", "20270121"];
  const labs = (dates: string[]) => icsText(...dates.map((date, index) => canvasLab(70 + index, date)));
  // The lectures from Friday on are each put off to the next one.
  const lessons = ["20261221", "20261223", "20261225", "20261228", "20261230", "20270101", "20270104", "20270106", "20270108", "20270111", "20270113", "20270115"];
  const lectures = (dates: string[]) => icsText(...dates.map((date, index) => lecture(index, date)));
  for (const [before, after, lost, usual] of [
    [labs(thursdays.slice(0, 4)), labs(thursdays.slice(1)), ["Organic Lab", "Thu 1:00 PM–2:50 PM"], [3]],
    // Only this one, by two weeks, so that the calendar has two of them then.
    [labs(thursdays), labs(["20270107", ...thursdays.slice(1)]), ["Organic Lab", "Thu 1:00 PM–2:50 PM"], [3]],
    [lectures(lessons), lectures([...lessons.slice(0, 2), ...lessons.slice(3)]), ["CHEM 101 lecture", "Fri 9:00 AM–9:50 AM"], [0, 2, 4]],
  ] as const) {
    const first = updated(planner(EMPTY), before, morningOf("2026-12-21"));
    const news = newsIn(first, after, NOW);
    assert.deepEqual(goneIn(news), [[...lost, true, true]]);
    assert.equal(news.length, 1);
    let saved = updated(first, after, NOW);
    assert.deepEqual(titlesOf(saved.cancelled ?? []), [lost[0]]);
    assert.deepEqual(newsIn(saved, after, NOW), []);
    for (const monday of LATER_WEEKS) {
      const now = morningOf(monday);
      saved = newWeekAfter(saved, now).week;
      const days = startsIn(saved).map((start) => (Date.parse(`${start.slice(0, 10)}T00:00Z`) - Date.parse(`${monday}T00:00Z`)) / 86_400_000);
      assert.deepEqual(days, usual, monday);
      assert.deepEqual(newsIn(saved, after, now), []);
    }
  }

  // The student has called it off already, so there is nothing to say of it.
  const own = updated(planner(EMPTY), labs(thursdays.slice(0, 4)), NOW);
  const [lab] = own.coreFixedEvents;
  assert.deepEqual(newsIn({ ...own, ...withCancelled(own, lab.id) }, labs(thursdays.slice(1)), NOW), []);

  // What moves to a time at which only something else takes place then has moved.
  // LoadLens copies no personal event into the next week, so that counts as something else.
  for (const [title, onTuesday] of [["CHEM 101 lecture", "HIST 20 lecture"], ["Chess club", "Chess club"]]) {
    const tuesday = lecture(2, "20261222", onTuesday);
    const first = updated(planner(EMPTY), icsText(tuesday, lecture(1, "20261224", title)), morningOf("2026-12-21"));
    assert.deepEqual(kinds(newsIn(first, icsText(tuesday, lecture(1, "20261229", title)), NOW)), [["change", title, true]]);
  }
  // Nor does it copy a date that a class has in a later week into the week after that one.
  const twoLessons = (wednesday: string, friday: string) => icsText(
    ESSAY,
    ...[wednesday, friday].map((start, index) => [`UID:lesson-${index}@timetable`, `DTSTART:${start}00Z`, "DURATION:PT50M", "SUMMARY:CHEM 101 lecture"]),
  );
  const once = updated(updated(planner(EMPTY), twoLessons("20261223T1500", "20261225T1500"), NOW), twoLessons("20270108T2000", "20261225T1500"), NOW);
  assert.deepEqual(startsIn(once), ["2026-12-25T09:00", "2027-01-08T14:00"]);
  assert.deepEqual(kinds(newsIn(once, twoLessons("20270108T2000", "20270115T2000"), NOW)), [["change", "CHEM 101 lecture", true]]);

  // One that has moved to another time, and from there onto its usual one.
  const others = thursdays.slice(1).map((date, index) => canvasLab(71 + index, date));
  let twice = updated(own, icsText(canvasLab(70, "20270108", "16"), ...others), NOW);
  assert.deepEqual(startsIn(twice), ["2027-01-08T10:00"]);
  twice = updated(twice, icsText(canvasLab(70, "20270107"), ...others), NOW);
  assert.deepEqual([startsIn(twice), titlesOf(twice.cancelled ?? [])], [[], ["Organic Lab"]]);
});

test("a class that its calendar has called off and has again takes place after all", () => {
  const others = [ESSAY, ...["20261231", "20270107", "20270114", "20270121"].map((date, index) => canvasLab(71 + index, date))];
  const usual = icsText(canvasLab(70, "20261224"), ...others);
  const [tuesday, wednesday] = [NOW, morningOf(WEDNESDAY)];
  const start = updated(planner(EMPTY), usual, morningOf("2026-12-21"));
  // Also when the student has planned the next week already.
  const ahead = weekAhead(start);
  const planned = savedWithNext(ahead, { ...ahead.next, routineExceptions: {} }, start);
  assert.ok(planned.nextWeek);

  for (const [what, off, kind] of [
    ["it moves to a later week", icsText(canvasLab(70, "20270108", "16"), ...others), "change"],
    ["it moves into the next week", icsText(canvasLab(70, "20270101", "16"), ...others), "change"],
    ["it is put off by a week", icsText(canvasLab(70, "20261231"), ...others), "events"],
    ["it is deleted", icsText(...others), "events"],
  ] as const) {
    for (const before of [start, planned]) {
      const calledOff = updated(before, off, tuesday);
      assert.deepEqual(startsIn(calledOff).filter((time) => time < "2026-12-28"), [], what);
      assert.equal(calledOff.cancelled?.length, 1, what);
      assert.deepEqual(newsIn(calledOff, off, tuesday), [], what);
      assert.deepEqual(kinds(newsIn(calledOff, usual, wednesday)), [[kind, "Organic Lab", true]], what);
      let saved = updated(calledOff, usual, wednesday);
      assert.deepEqual([startsIn(saved), saved.cancelled], [["2026-12-24T13:00"], []], what);
      assert.deepEqual(saved.coreFixedEvents[0].source, start.coreFixedEvents[0].source, what);
      for (const [monday, lab] of [["2026-12-28", "2026-12-31"], ["2027-01-04", "2027-01-07"], ["2027-01-11", "2027-01-14"]]) {
        const now = morningOf(monday);
        saved = newWeekAfter(saved, now).week;
        assert.deepEqual(startsIn(saved), [`${lab}T13:00`], what);
        assert.deepEqual(newsIn(saved, usual, now), [], what);
      }
    }
  }
});

test("a class that is on again is as the student had it, whatever its new entry is called", () => {
  const nextWeeks = canvasLab(71, "20261231");
  const others = [ESSAY, canvasLab(72, "20270107")];
  const start = updated(planner(EMPTY), icsText(canvasLab(70, "20261224"), nextWeeks, ...others), NOW);
  const [lab] = start.coreFixedEvents;
  const mine = { ...lab, category: "work", location: "online" } as const;
  const calledOff = updated({ ...start, coreFixedEvents: [mine] }, icsText(nextWeeks, ...others), NOW);
  // The teacher makes a new entry for it.
  const again = icsText(canvasLab(90, "20261224"), nextWeeks, ...others);
  const [offer] = newsIn(calledOff, again, NOW);
  assert.deepEqual(offer.kind === "events" && [offer.category, offer.location], ["work", "online"]);
  const [back, ...more] = updated(calledOff, again, NOW).coreFixedEvents;
  assert.deepEqual([back.id, back.category, back.location, more], [mine.id, "work", "online", []]);

  // The student has a name of their own for it, by which the calendar does not know it.
  const renamed = { ...start, coreFixedEvents: [{ ...lab, title: "Lab with Dr. Lee" }] };
  const putOff = icsText(canvasLab(70, "20261231"), ...others);
  const off = updated(renamed, putOff, NOW);
  assert.deepEqual(titlesOf(off.cancelled ?? []), ["Lab with Dr. Lee"]);
  assert.deepEqual(newsIn(off, putOff, NOW), []);
  const saved = updated(off, icsText(canvasLab(70, "20261224"), nextWeeks, ...others), NOW);
  assert.deepEqual([titlesOf(saved.coreFixedEvents), saved.cancelled], [["Lab with Dr. Lee"], []]);

  // Of two entries for it, one is that class.
  const twice = updated(calledOff, icsText(canvasLab(70, "20261224"), canvasLab(90, "20261224"), nextWeeks, ...others), NOW);
  assert.deepEqual(twice.coreFixedEvents.map(({ id }) => id === mine.id), [true, false]);
  assert.deepEqual(twice.cancelled, []);

  // What else takes place at that time does not bring it back.
  const hours = ["UID:hours@school", ...canvasLab(70, "20261224").slice(1, 3), "SUMMARY:Office hours"];
  assert.deepEqual(titlesOf(updated(calledOff, icsText(hours, nextWeeks, ...others), NOW).cancelled ?? []), ["Organic Lab"]);
});

test("a class that the student has called off themselves stays off", () => {
  const labs = ["20261224", "20261231", "20270107", "20270114"].map((date, index) => canvasLab(70 + index, date));
  const [usual, without] = [icsText(ESSAY, ...labs), icsText(ESSAY, ...labs.slice(1))];
  const start = updated(planner(EMPTY), usual, NOW);
  const off = (saved: WeeklyPlannerSnapshot): WeeklyPlannerSnapshot => ({ ...saved, ...withCancelled(saved, saved.coreFixedEvents[0].id) });
  assert.deepEqual(newsIn(off(start), usual, NOW), []);

  // Although its calendar had called it off before, this week or in the last one.
  const calledOff = updated(start, without, NOW);
  const [cancelled] = calledOff.cancelled ?? [];
  const putBack = { ...calledOff, ...withPutBack(calledOff, cancelled.id) };
  assert.deepEqual(putBack.coreFixedEvents, start.coreFixedEvents);
  assert.deepEqual(newsIn(off(putBack), usual, NOW), []);
  const now = morningOf("2026-12-28");
  const { week } = newWeekAfter(calledOff, now);
  assert.deepEqual(startsIn(week), ["2026-12-31T13:00"]);
  assert.deepEqual(newsIn(off(week), usual, now), []);
});

test("a calendar that does not tell of the week after takes no class out for good", () => {
  const history = [lecture(4, "20261222", "HIST 20 lecture"), lecture(5, "20261224", "HIST 20 lecture")];
  const club = ["UID:club@school", "DTSTART:20261226T200000Z", "DURATION:PT1H", "SUMMARY:Chess club"];
  const [monday, wednesday, friday] = [lecture(1, "20261221"), lecture(2, "20261223"), lecture(3, "20261225")];
  const first = taking(icsText(monday, wednesday, friday, ...history, club), EMPTY, { now: morningOf("2026-12-21") });
  const text = icsText(monday, friday, ...history, club);
  const offers = read(text, first);
  assert.deepEqual(goneIn(offers), [["CHEM 101 lecture", "Wed 9:00 AM–9:50 AM", true, true]]);
  assert.equal(offers.length, 1);
  const next = withOffers(first, offers, settings, NOW);
  assert.deepEqual([startsIn(next).length, startsIn({ coreFixedEvents: next.cancelled ?? [] })], [5, ["2026-12-23T09:00"]]);
  const { week } = newWeekAfter(planner(next), morningOf("2026-12-28"));
  assert.deepEqual(startsIn(week).map((start) => start.slice(8, 10)), ["28", "29", "30", "31", "01"]);

  // One that ends in the middle of the next week tells of its first days alone.
  const until = (...lessons: string[][]) => icsText(...lessons, lecture(6, "20261228"), lecture(7, "20261230"));
  const goneOf = (...lessons: string[][]) => goneIn(read(until(...lessons), taking(until(monday, wednesday, friday))));
  assert.deepEqual(goneOf(monday, wednesday), [["CHEM 101 lecture", "Fri 9:00 AM–9:50 AM", true, true]]);
  for (const [hour, when, comesAgain] of [["13", "Wed 7:00 AM–8:50 AM", false], ["20", "Wed 2:00 PM–3:50 PM", true]] as const) {
    const lab = canvasLab(55, "20261223", hour);
    assert.deepEqual(goneIn(read(until(monday, wednesday), taking(until(monday, wednesday, lab)))), [["Organic Lab", when, comesAgain, true]]);
  }
  // So a date of the class that moves into those days moves alone.
  const [moved] = read(icsText(monday, wednesday, [friday[0], "DTSTART:20261229T200000Z", ...friday.slice(2)], lecture(6, "20261228"), lecture(7, "20261230")), first)
    .filter(({ kind }) => kind === "change");
  assert.equal(moved.kind === "change" && moved.comesAgain, true);

  // In the week when the clocks change, the next lecture is an hour less or more away.
  const march = { ...settings, horizonStartAt: at("2027-03-08", "08:00"), horizonEndAt: at("2027-03-14", "21:00") };
  const central = (id: number, day: string, course = "HIST 20") =>
    [`UID:${id}@timetable`, `DTSTART;TZID=America/Chicago:202703${day}T090000`, "DURATION:PT50M", `SUMMARY:${course} lecture`];
  const inMarch = { now: Date.parse(at("2027-03-08", "10:00")), settings: march };
  const untilWednesday = (...lessons: string[][]) => icsText(central(1, "08"), ...lessons, central(8, "11", "PHYS 7"), central(9, "17", "CHEM 101"));
  assert.deepEqual(goneIn(read(untilWednesday(), taking(untilWednesday(central(2, "10")), EMPTY, inMarch), inMarch)), [
    ["HIST 20 lecture", "Mon, Wed 9:00 AM–9:50 AM", false, true],
  ]);
});

test("a work shift that is over stays in its week while the calendar has others", () => {
  const shift = (id: number, start: string, hours: number) => [`UID:shift-${id}@work`, `DTSTART:${start}00Z`, `DURATION:PT${hours}H`, "SUMMARY:Cafe shift"];
  const [monday, wednesday, ...others] = [shift(1, "20261221T1500", 5), shift(2, "20261223T1800", 4), shift(3, "20261225T2200", 4), shift(4, "20261229T1600", 4), shift(5, "20270102T1500", 6)];
  const first = taking(icsText(monday, wednesday, ...others), EMPTY, { now: morningOf("2026-12-21") });
  const offers = read(icsText(monday, ...others), first);
  assert.deepEqual(goneIn(offers), [["Cafe shift", "Wed 12:00 PM–4:00 PM", false, true]]);
  assert.deepEqual(startsIn(withOffers(first, offers, settings, NOW)), ["2026-12-21T09:00", "2026-12-25T16:00"]);
});

test("a class that is over and has no other date is offered without a tick, unless the calendar does not tell", () => {
  const history = ["20261222", "20261224", "20261229", "20261231"].map((date, index) => lecture(20 + index, date, "HIST 20 lecture"));
  const chemistry = ["20261221", "20261223", "20261225", "20261228", "20261230"].map((date, index) => lecture(index, date));
  const first = taking(school(...chemistry, ...history), EMPTY, { now: morningOf("2026-12-21") });
  // The student drops it, and takes the same file once more.
  const text = school(chemistry[0], ...history);
  const next = taking(text, first);
  assert.deepEqual([...new Set(titlesOf(next.coreFixedEvents))], ["HIST 20 lecture"]);
  const again = read(text, next, { now: morningOf(WEDNESDAY) });
  assert.deepEqual(kinds(again), [["events", "CHEM 101 lecture", false]]);
  const isOver = (offers: Offer[]) => offers.flatMap((offer) => offer.kind === "events" ? [[offer.title, offer.isOver, offer.isTaken]] : []);
  assert.deepEqual(isOver(again), [["CHEM 101 lecture", true, false]]);

  const offered = (...events: string[][]) => isOver(read(school(...events), EMPTY));
  // It goes on, on this day or another, or is on right now.
  assert.deepEqual(offered(chemistry[0], chemistry[3]), [["CHEM 101 lecture", false, true]]);
  assert.deepEqual(offered(chemistry[0], chemistry[4]), [["CHEM 101 lecture", false, true]]);
  const weekly = ["UID:weekly@school", "DTSTART;TZID=America/Chicago:20261130T090000", "DURATION:PT50M", "SUMMARY:PHYS 7 lecture"];
  assert.deepEqual(offered([...weekly, "RRULE:FREQ=WEEKLY"]), [["PHYS 7 lecture", false, true]]);
  assert.deepEqual(isOver(read(icsText([...weekly, "RRULE:FREQ=WEEKLY;UNTIL=20261222T000000Z"]), EMPTY)), [["PHYS 7 lecture", true, false]]);
  // What LoadLens has only once does no harm.
  assert.deepEqual(offered(lecture(30, "20261221", "Dentist")), [["Dentist", false, true]]);
  // A file until next Monday evening says it of Monday's class, but one on Tuesday may go on.
  const untilMonday = ["UID:movie@home", "DTSTART:20261228T230000Z", "DURATION:PT2H", "SUMMARY:Movie night"];
  const wednesday = { now: morningOf(WEDNESDAY) };
  assert.deepEqual(isOver(read(icsText(chemistry[0], untilMonday), EMPTY, wednesday)), [["CHEM 101 lecture", true, false]]);
  assert.deepEqual(isOver(read(icsText(chemistry[0], lecture(31, "20261222"), untilMonday), EMPTY, wednesday)), [["CHEM 101 lecture", false, true]]);
  // A file of this week alone cannot say that a class is over.
  const club = ["UID:club@school", "DTSTART:20261226T200000Z", "DURATION:PT1H", "SUMMARY:Chess club"];
  assert.deepEqual(isOver(read(icsText(chemistry[0], club), EMPTY)), [["CHEM 101 lecture", false, true], ["Chess club", false, true]]);
});

test("a calendar that holds just half of what came from one of its name may be another", () => {
  const exam = ["UID:exam@uni", "DTSTART:20261224T150000Z", "DTEND:20261224T170000Z", "SUMMARY:Biology final exam"];
  const party = ["UID:party@both", "DTSTART:20261223T230000Z", "DTEND:20261224T010000Z", "SUMMARY:Holiday party"];
  const shift = ["UID:shift@work", "DTSTART:20261227T160000Z", "DTEND:20261227T220000Z", "SUMMARY:Sunday shift"];
  const doubtsIn = (offers: Offer[]) => offers.flatMap((offer) => offer.kind === "gone" ? [[offer.title, offer.isTaken, offer.doubt]] : []);
  const first = taking(school(exam, party));
  const offers = read(school(party, shift), first);
  assert.deepEqual(kinds(offers), [["gone", "Biology final exam", false], ["events", "Sunday shift", true]]);
  assert.deepEqual(doubtsIn(offers), [["Biology final exam", false, "other-calendar"]]);
  // So the first one does not miss the shift later.
  const both = withOffers(first, offers, settings, NOW);
  assert.deepEqual(both.coreFixedEvents.map(({ source }) => source.calendarId !== undefined), [true, true, false]);
  assert.deepEqual(read(school(exam, party), both), []);

  // With more than half there is no doubt, nor about an entry that is still there without its time.
  assert.deepEqual(doubtsIn(read(school(party, SURVEY), taking(school(exam, party, SURVEY)))), [["Biology final exam", true, null]]);
  assert.deepEqual(doubtsIn(read(school([...exam, "STATUS:CANCELLED"], shift), taking(school(exam, party)))), [
    ["Holiday party", false, "other-calendar"],
    ["Biology final exam", true, null],
  ]);
  // The Canvas calendar is the student's own.
  assert.deepEqual(doubtsIn(read(school(party), first, canvas)), [["Biology final exam", true, null]]);
});
