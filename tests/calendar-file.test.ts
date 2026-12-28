import assert from "node:assert/strict";
import test from "node:test";
import { entryOf, idLater, readCalendar, type DaysToRead } from "../lib/loadlens/calendar-file.ts";

const TWO_WEEKS = { from: "2026-12-21", to: "2027-01-03", timeZone: "America/Chicago" };

/** A calendar file that holds these lines, with the line ends the standard asks for. */
function calendar(...lines: string[]) {
  return ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines.flatMap((line) => line.trim().split(/\n\s*/)), "END:VCALENDAR", ""].join("\r\n");
}

/** One event with these lines besides its beginning and end. */
function vevent(lines: string) {
  return `BEGIN:VEVENT\n${lines.trim()}\nEND:VEVENT`;
}

function read(text: string, days: DaysToRead = TWO_WEEKS) {
  const contents = readCalendar(text, days);
  assert.ok(contents, "the file is not read as a calendar");
  return contents;
}

const items = (text: string, days: DaysToRead = TWO_WEEKS) => read(text, days).items;

test("a Canvas feed gives deadlines, events and all-day entries", () => {
  const contents = read(calendar(
    "PRODID:icalendar-ruby",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:Sam Lee Calendar (Canvas)",
    vevent(`
      DTSTAMP:20261116T062500Z
      UID:event-assignment-101
      DTSTART;VALUE=DATE;VALUE=DATE:20261222
      CLASS:PUBLIC
      DESCRIPTION:Submit <b>two</b> pages\\, double spaced.
      SEQUENCE:0
      SUMMARY:Essay 2 [ENGL 1302]
      URL:https://canvas.example.edu/calendar?include_contexts=course_1&month=12&year=2026#assignment_101
      X-ALT-DESC;FMTTYPE=text/html:<p>Submit <b>two</b> pages</p>`),
    vevent(`
      UID:event-assignment-override-7
      DTSTART:20261223T230000Z
      DTEND:20261223T230000Z
      SUMMARY:Lab report (Section 2) [CHEM 1411]`),
    vevent(`
      UID:event-calendar-event-55
      DTSTART:20261221T150000Z
      DTEND:20261221T160000Z
      LOCATION:Library
      SUMMARY:Review session [CHEM 1411]`),
    vevent(`
      UID:event-calendar-event-56
      DTSTART;VALUE=DATE;VALUE=DATE:20261224
      SUMMARY:Campus closed`),
  ));

  assert.deepEqual({ items: contents.items, unreadable: contents.unreadable }, {
    unreadable: 0,
    items: [
      {
        kind: "event",
        id: "event-calendar-event-55",
        seriesId: "event-calendar-event-55",
        title: "Review session [CHEM 1411]",
        startAt: "2026-12-21T09:00:00-06:00",
        endAt: "2026-12-21T10:00:00-06:00",
        isFree: false,
      },
      // Canvas writes an assignment due at 11:59 PM as an all-day event.
      { kind: "deadline", id: "event-assignment-101", title: "Essay 2 [ENGL 1302]", deadlineAt: "2026-12-22T23:59:00-06:00" },
      { kind: "deadline", id: "event-assignment-override-7", title: "Lab report (Section 2) [CHEM 1411]", deadlineAt: "2026-12-23T17:00:00-06:00" },
      { kind: "all-day", id: "event-calendar-event-56", title: "Campus closed", deadlineAt: "2026-12-24T23:59:00-06:00" },
    ],
  });
});

test("an assignment whose date differs for a section is known as that assignment", () => {
  const due = (uid: string, assignment: number) => vevent(`
    UID:${uid}
    DTSTART:20261223T230000Z
    SUMMARY:${uid}
    URL;VALUE=URI:https://canvas.example.edu/calendar?include_contexts=course_1&month=12&year=2026#assignment_${assignment}`);
  const canvas = read(calendar(
    due("event-assignment-override-7", 101),
    due("event-assignment-102", 102),
    due("event-sub-assignment-4", 103),
  ));
  assert.deepEqual(canvas.items.map(({ id, title }) => [id, title]), [
    ["event-assignment-101", "event-assignment-override-7"],
    ["event-assignment-102", "event-assignment-102"],
    ["event-sub-assignment-4", "event-sub-assignment-4"],
  ]);
  assert.equal(entryOf("event-assignment-101", canvas), "single");
  assert.deepEqual([...canvas.formerIds], [["event-assignment-override-7", "event-assignment-101"]]);

  // A teacher's calendar has an assignment once for each section, so there its name is not enough.
  const sections = ["event-assignment-override-7", "event-assignment-override-8"];
  assert.deepEqual(items(calendar(...sections.map((uid) => due(uid, 101)))).map(({ id }) => id), sections);
});

test("a weekly class takes place on its days, without the dates left out, and as moved or cancelled", () => {
  const lectures = items(calendar(
    vevent(`
      UID:lecture
      DTSTART;TZID=America/Chicago:20260824T100000
      DTEND;TZID=America/Chicago:20260824T105000
      RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261231T160000Z
      EXDATE;TZID=America/Chicago:20261225T100000
      SUMMARY:Calculus`),
    // Moved to the afternoon, and written in UTC, unlike the series.
    vevent(`
      UID:lecture
      RECURRENCE-ID:20261223T160000Z
      DTSTART;TZID=America/Chicago:20261223T140000
      DTEND;TZID=America/Chicago:20261223T145000
      SUMMARY:Calculus review`),
    vevent(`
      UID:lecture
      RECURRENCE-ID;TZID=America/Chicago:20261228T100000
      DTSTART;TZID=America/Chicago:20261228T100000
      DTEND;TZID=America/Chicago:20261228T105000
      STATUS:CANCELLED
      SUMMARY:Calculus`),
  ));

  assert.deepEqual(lectures.map((item) => [item.id, item.title, item.kind === "event" && item.startAt]), [
    ["lecture/2026-12-21", "Calculus", "2026-12-21T10:00:00-06:00"],
    ["lecture/2026-12-23", "Calculus review", "2026-12-23T14:00:00-06:00"],
    ["lecture/2026-12-30", "Calculus", "2026-12-30T10:00:00-06:00"],
  ]);
  assert.ok(lectures.every((item) => item.kind === "event" && item.seriesId === "lecture"));
});

test("an evening class keeps one id for each date, however the file writes the change", () => {
  const seminar = `
    UID:seminar
    DTSTART;TZID=America/Chicago:20261202T190000
    DURATION:PT2H
    RRULE:FREQ=WEEKLY
    SUMMARY:Seminar`;
  const moved = vevent(`
    UID:seminar
    RECURRENCE-ID:20261224T010000Z
    DTSTART:20261223T230000Z
    DURATION:PT2H
    SUMMARY:Seminar`);
  const [regular] = items(calendar(vevent(seminar)));
  const [changed, next] = items(calendar(vevent(seminar), moved));
  assert.equal(regular.id, "seminar/2026-12-23");
  assert.deepEqual([changed.id, changed.kind === "event" && changed.startAt], ["seminar/2026-12-23", "2026-12-23T17:00:00-06:00"]);
  assert.equal(next.id, "seminar/2026-12-30");
});

test("extra dates of an event count too, once each", () => {
  const dates = items(calendar(vevent(`
    UID:shift
    DTSTART:20261221T150000Z
    DTEND:20261221T190000Z
    RDATE:20261221T150000Z,20261224T180000Z
    RDATE;VALUE=PERIOD:20261229T150000Z/PT4H
    SUMMARY:Shift`)));
  assert.deepEqual(dates.map((item) => item.kind === "event" && [item.startAt, item.endAt]), [
    ["2026-12-21T09:00:00-06:00", "2026-12-21T13:00:00-06:00"],
    ["2026-12-24T12:00:00-06:00", "2026-12-24T16:00:00-06:00"],
    ["2026-12-29T09:00:00-06:00", "2026-12-29T13:00:00-06:00"],
  ]);
});

/** Outlook's own name and rules for US Eastern time. */
const OUTLOOK_EASTERN = `
  BEGIN:VTIMEZONE
  TZID:Eastern Standard Time
  BEGIN:STANDARD
  DTSTART:16011104T020000
  RRULE:FREQ=YEARLY;BYDAY=1SU;BYMONTH=11
  TZOFFSETFROM:-0400
  TZOFFSETTO:-0500
  END:STANDARD
  BEGIN:DAYLIGHT
  DTSTART:16010311T020000
  RRULE:FREQ=YEARLY;BYDAY=2SU;BYMONTH=3
  TZOFFSETFROM:-0500
  TZOFFSETTO:-0400
  END:DAYLIGHT
  END:VTIMEZONE`;

test("a time is read in its own zone, by a name that is known or that the file explains", () => {
  const startOf = (start: string, days = TWO_WEEKS) => {
    const [item] = items(calendar(OUTLOOK_EASTERN, vevent(`UID:call\n${start}\nDURATION:PT30M\nSUMMARY:Call`)), days);
    return item?.kind === "event" ? item.startAt : item;
  };
  assert.equal(startOf("DTSTART:20261222T200000Z"), "2026-12-22T14:00:00-06:00");
  assert.equal(startOf("DTSTART;TZID=America/New_York:20261222T150000"), "2026-12-22T14:00:00-06:00");
  assert.equal(startOf('DTSTART;TZID="Eastern Standard Time":20261222T150000'), "2026-12-22T14:00:00-06:00");
  // Without a zone, or with a name nobody explains, it is the time on the student's own clock.
  assert.equal(startOf("DTSTART:20261222T150000"), "2026-12-22T15:00:00-06:00");
  assert.equal(startOf("DTSTART;TZID=Campus time:20261222T150000"), "2026-12-22T15:00:00-06:00");

  // Arizona keeps its clocks, so the hour between it and New York depends on the season.
  const july = { from: "2026-07-06", to: "2026-07-12", timeZone: "America/Phoenix" };
  assert.equal(startOf("DTSTART;TZID=Eastern Standard Time:20260707T150000", july), "2026-07-07T12:00:00-07:00");
  const november = { from: "2026-10-26", to: "2026-11-08", timeZone: "America/Phoenix" };
  assert.equal(startOf("DTSTART;TZID=Eastern Standard Time:20261101T013000", november), "2026-10-31T22:30:00-07:00");
  assert.equal(startOf("DTSTART;TZID=Eastern Standard Time:20261101T030000", november), "2026-11-01T01:00:00-07:00");
});

test("a zone whose clocks no longer change keeps its last offset", () => {
  const [item] = items(calendar(
    `BEGIN:VTIMEZONE
    TZID:Office
    BEGIN:DAYLIGHT
    DTSTART:20000402T020000
    RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=1SU;UNTIL=20220403T080000Z
    TZOFFSETFROM:-0600
    TZOFFSETTO:-0500
    END:DAYLIGHT
    BEGIN:STANDARD
    DTSTART:20001029T020000
    RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU;UNTIL=20221030T070000Z
    TZOFFSETFROM:-0500
    TZOFFSETTO:-0600
    END:STANDARD
    END:VTIMEZONE`,
    vevent("UID:call\nDTSTART;TZID=Office:20260707T150000\nDURATION:PT30M\nSUMMARY:Call"),
  ), { from: "2026-07-06", to: "2026-07-12", timeZone: "UTC" });
  assert.equal(item.kind === "event" && item.startAt, "2026-07-07T21:00:00+00:00");
});

test("a class keeps its local time when the clocks change", () => {
  const classes = items(calendar(vevent(`
    UID:morning
    DTSTART;TZID=America/Chicago:20261026T090000
    DTEND;TZID=America/Chicago:20261026T100000
    RRULE:FREQ=WEEKLY;COUNT=10
    SUMMARY:Morning class`)), { from: "2026-10-26", to: "2026-11-08", timeZone: "America/Chicago" });
  assert.deepEqual(classes.map((item) => item.kind === "event" && item.startAt), [
    "2026-10-26T09:00:00-05:00",
    "2026-11-02T09:00:00-06:00",
  ]);
});

test("a night shift ends at its own clock time when the clocks change, and an all-day event on its own day", () => {
  const november = { from: "2026-10-26", to: "2026-11-01", timeZone: "America/Chicago" };
  const night = vevent(`
    UID:night
    DTSTART;TZID=America/Chicago:20261024T220000
    DTEND;TZID=America/Chicago:20261025T060000
    RRULE:FREQ=WEEKLY
    SUMMARY:Night shift`);
  assert.deepEqual(items(calendar(night), november).map((item) => item.kind === "event" && [item.startAt, item.endAt]), [
    ["2026-10-31T22:00:00-05:00", "2026-11-01T06:00:00-06:00"],
  ]);
  const break_ = vevent("UID:break\nDTSTART;VALUE=DATE:20260307\nDTEND;VALUE=DATE:20260309\nSUMMARY:Break");
  assert.deepEqual(items(calendar(break_), { from: "2026-03-09", to: "2026-03-15", timeZone: "America/Chicago" }), []);
});

test("only what touches the days asked for is read", () => {
  const titles = items(calendar(
    vevent("UID:1\nDTSTART:20261221T040000Z\nDTEND:20261221T140000Z\nSUMMARY:Night shift into Monday"),
    vevent("UID:2\nDTSTART:20261221T040000Z\nDTEND:20261221T060000Z\nSUMMARY:Over at midnight"),
    vevent("UID:3\nDTSTART:20270104T050000Z\nDTEND:20270104T070000Z\nSUMMARY:Late on the last day"),
    vevent("UID:4\nDTSTART:20270104T060000Z\nDTEND:20270104T070000Z\nSUMMARY:The next day"),
    vevent("UID:5\nDTSTART:20270104T055900Z\nSUMMARY:Due at the last minute"),
    vevent("UID:6\nDTSTART;VALUE=DATE:20261214\nDTEND;VALUE=DATE:20261222\nSUMMARY:Finals until Monday"),
    vevent("UID:7\nDTSTART;VALUE=DATE:20261214\nDTEND;VALUE=DATE:20261221\nSUMMARY:Finals until Sunday"),
    vevent("UID:8\nDTSTART:19980105T150000Z\nDTEND:19980105T160000Z\nRRULE:FREQ=WEEKLY;UNTIL=19980601\nSUMMARY:Long over"),
  )).map(({ title }) => title);
  assert.deepEqual(titles, ["Night shift into Monday", "Finals until Monday", "Late on the last day", "Due at the last minute"]);
});

test("what has moved far ahead is read too, and a series only as far as it is asked for", () => {
  const read = items(calendar(
    vevent("UID:class\nDTSTART:20261201T150000Z\nDURATION:PT1H\nRRULE:FREQ=WEEKLY\nSUMMARY:Class"),
    vevent("UID:class\nRECURRENCE-ID:20261222T150000Z\nDTSTART:20270601T150000Z\nDURATION:PT1H\nSUMMARY:Moved class"),
    vevent("UID:essay\nDTSTART:20270501T150000Z\nSUMMARY:Essay"),
    "BEGIN:VTODO\nUID:books\nDUE;VALUE=DATE:20270401\nSUMMARY:Return books\nEND:VTODO",
    vevent("UID:reunion\nDTSTART:20280101T150000Z\nSUMMARY:Reunion"),
  ), { ...TWO_WEEKS, seriesTo: TWO_WEEKS.to, to: "2027-12-27" });
  assert.deepEqual(read.map(({ id, title }) => [id, title]), [
    ["class/2026-12-29", "Class"],
    ["books", "Return books"],
    ["essay", "Essay"],
    ["class/2026-12-22", "Moved class"],
  ]);
});

test("a calendar tells which entries it holds, what it is called and whether it has its end", () => {
  const entries = [
    vevent("UID:class\nDTSTART:20261222T150000Z\nDURATION:PT1H\nRRULE:FREQ=WEEKLY\nSUMMARY:Class"),
    vevent("UID:class\nRECURRENCE-ID:20261229T150000Z\nDTSTART:20261229T150000Z\nSTATUS:CANCELLED\nSUMMARY:Class"),
    vevent("UID:shift\nDTSTART:20261222T150000Z\nDURATION:PT1H\nRDATE:20261229T150000Z\nSUMMARY:Shift"),
    vevent("UID:lab\nDTSTART:20261222T150000Z\nDURATION:PT1H\nRRULE:FREQ=WEEKLY\nSUMMARY:Lab"),
    vevent("UID:lab\nRECURRENCE-ID:20261229T150000Z\nDTSTART:later\nSUMMARY:Lab"),
    vevent("UID:old\nDTSTART:20200106T150000Z\nSUMMARY:Long over"),
    vevent("UID:off\nDTSTART:20261223T150000Z\nSTATUS:CANCELLED\nSUMMARY:Called off"),
    "BEGIN:VTODO\nUID:books\nDUE;VALUE=DATE:20261222\nSTATUS:COMPLETED\nSUMMARY:Return books\nEND:VTODO",
    vevent("UID:room/2026-12-22\nDTSTART:20261222T150000Z\nSUMMARY:A date in its own id"),
  ];
  const text = calendar("X-WR-CALNAME:School", ...entries);
  const school = read(text);
  assert.deepEqual(Object.fromEntries(school.entries), {
    class: "series", shift: "series", lab: "unreadable", old: "single", off: "single", books: "single", "room/2026-12-22": "single",
  });
  assert.deepEqual(
    ["class/2026-12-22", "class/2026-12-22/2", "old", "old/2", "room/2026-12-22", "lab/2026-12-29", "room", "nobody"]
      .map((id) => entryOf(id, school)),
    ["series", "series", "single", "single", "single", "unreadable", undefined, undefined],
  );

  assert.equal(school.isWhole, true);
  assert.equal(read(text.split("UID:old")[0]).isWhole, false);
  assert.equal(read(`${text}${text.split("UID:old")[0]}`).isWhole, false, "one of two calendars has no end");

  const idOf = (...lines: string[]) => read(calendar(...lines)).id;
  assert.equal(idOf("NAME:School"), school.id);
  assert.equal(idOf("NAME:Another name", "X-WR-CALNAME:School"), school.id);
  assert.notEqual(idOf("X-WR-CALNAME:Work"), school.id);
  assert.equal(idOf("X-WR-CALNAME:"), undefined);
  // Outlook calls each calendar "Calendar" at first, and tells them apart in a line of its own.
  const outlook = idOf("X-WR-CALNAME:School", "X-WR-RELCALID:{0000002E-7A1B}");
  assert.equal(new Set([school.id, outlook, idOf("X-WR-CALNAME:School", "X-WR-RELCALID:{0000002E-90C4}")]).size, 3);
  assert.notEqual(idOf("X-WR-RELCALID:{0000002E-7A1B}"), undefined);
  assert.ok(!JSON.stringify(school.id).includes("School"), "the name can be the student's own");
});

test("a file covers the days that it was saved for, or else what lies between its single entries", () => {
  const spanOf = (...lines: string[]) => {
    const { startMs, endMs } = read(calendar(...lines)).span;
    return [startMs, endMs].map((ms) => Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 16) : ms);
  };
  // A file of one week holds the whole rule of a class, and a date that has moved with it.
  const lecture = [
    vevent("UID:class\nDTSTART:20260824T150000Z\nDURATION:PT1H\nRRULE:FREQ=WEEKLY\nSUMMARY:Class"),
    vevent("UID:class\nRECURRENCE-ID:20261221T150000Z\nDTSTART:20270601T150000Z\nDURATION:PT1H\nSUMMARY:Class"),
  ];
  assert.deepEqual(spanOf(...lecture), [Infinity, -Infinity]);
  const essay = vevent("UID:essay\nDTSTART:20261223T235900\nSUMMARY:Essay");
  assert.deepEqual(spanOf(...lecture, essay), ["2026-12-24T05:59", "2026-12-24T05:59"]);
  // A file holds its entries in any order.
  assert.deepEqual(spanOf(
    vevent("UID:late\nDTSTART:later\nSUMMARY:No time"),
    essay,
    vevent("UID:party\nDTSTART;VALUE=DATE:20280101\nSUMMARY:Party"),
    "BEGIN:VTODO\nUID:books\nDUE:20201005T170000Z\nSTATUS:COMPLETED\nSUMMARY:Return books\nEND:VTODO",
    vevent("UID:lunch\nDTSTART:20261224T120000\nSUMMARY:Lunch"),
  ), ["2020-10-05T17:00", "2028-01-01T06:00"]);

  // As Outlook saves a range of days, with the class that it finds in them.
  const range = ["X-CLIPSTART:20261221T060000Z", "X-CLIPEND:20261228T060000Z"];
  assert.deepEqual(spanOf(...range, ...lecture, essay), ["2026-12-21T06:00", "2026-12-28T06:00"]);
  assert.deepEqual(spanOf(range[0], essay), ["2026-12-24T05:59", "2026-12-24T05:59"]);
});

test("an event of a day or longer blocks no hours, and an event the calendar calls free says so", () => {
  const [conference, open] = items(calendar(
    vevent("UID:1\nDTSTART:20261221T150000Z\nDTEND:20261223T230000Z\nSUMMARY:Conference"),
    vevent("UID:2\nDTSTART:20261224T150000Z\nDTEND:20261224T160000Z\nTRANSP:TRANSPARENT\nSUMMARY:Open lab"),
  ));
  assert.deepEqual([conference.kind, conference.kind === "all-day" && conference.deadlineAt], ["all-day", "2026-12-23T23:59:00-06:00"]);
  assert.equal(open.kind === "event" && open.isFree, true);
});

test("a to-do with a due date is a deadline, unless it is done or cancelled", () => {
  const todo = (lines: string) => `BEGIN:VTODO\n${lines}\nEND:VTODO`;
  assert.deepEqual(items(calendar(
    todo("UID:a\nDUE;VALUE=DATE:20261222\nSUMMARY:Return books"),
    todo("UID:b\nDUE;TZID=America/Chicago:20261223T120000\nSTATUS:NEEDS-ACTION\nSUMMARY:Pay fees"),
    todo("UID:c\nDUE:20261223T120000Z\nSTATUS:COMPLETED\nSUMMARY:Done"),
    todo("UID:d\nSUMMARY:Some day"),
  )), [
    { kind: "deadline", id: "a", title: "Return books", deadlineAt: "2026-12-22T23:59:00-06:00" },
    { kind: "deadline", id: "b", title: "Pay fees", deadlineAt: "2026-12-23T12:00:00-06:00" },
  ]);
});

test("a title is read whole, on one line, and cut when it is too long for the calendar", () => {
  const titleOf = (summary: string) =>
    items(calendar(`BEGIN:VEVENT`, `UID:1`, `DTSTART:20261222T150000Z`, summary, `END:VEVENT`))[0].title;
  assert.equal(titleOf("SUMMARY;LANGUAGE=en-us:Reading\\, part 1\\; notes \\\\ more\\nsecond line"), "Reading, part 1; notes \\ more second line");
  assert.equal(titleOf("SUMMARY:"), "Untitled");
  assert.equal(titleOf(`SUMMARY:${"x".repeat(200)}`), `${"x".repeat(119)}…`);
  const folded = calendar(vevent("UID:1\nDTSTART:20261222T150000Z\nSUMMARY:Organic chemistry"))
    .replace("Organic chemistry", "Organic ch\r\n emistry with a tab\r\n\t too");
  assert.equal(items(folded)[0].title, "Organic chemistry with a tab too");
});

test("events that share an id are kept apart, and a copy is dropped", () => {
  const lab = (start: string) => vevent(`UID:same\nDTSTART:${start}\nDURATION:PT1H\nSUMMARY:Lab`);
  const labs = items(calendar(lab("20261221T150000Z"), lab("20261223T150000Z"), lab("20261223T150000Z")));
  assert.equal(labs.length, 2);
  assert.equal(new Set(labs.map(({ id }) => id)).size, 2);
  // An id is required, but some files leave it out.
  assert.equal(items(calendar(vevent("DTSTART:20261221T150000Z\nDURATION:PT1H\nSUMMARY:Lab"))).length, 1);
});

test("a long id is cut to what the planner accepts, and stays the same and its own", () => {
  // As Outlook writes them: the ids of one mailbox share a long beginning.
  const uid = (end: string) => `event-assignment-${"040000008200E00074C5B7101A82E008".repeat(5)}${end}`;
  const text = calendar(
    vevent(`UID:${uid("1")}\nDTSTART:20261222T150000Z\nDTEND:20261222T160000Z\nRRULE:FREQ=DAILY;COUNT=2\nSUMMARY:Class`),
    vevent(`UID:${uid("2")}\nDTSTART;VALUE=DATE:20261223\nSUMMARY:Essay`),
    vevent(`UID:${uid("1")}\nDTSTART:20261222T180000Z\nDTEND:20261222T190000Z\nRRULE:FREQ=DAILY;COUNT=2\nSUMMARY:Lab`),
  );
  const read = items(text);
  const ids = read.map(({ id }) => id);
  assert.equal(new Set(ids).size, 5);
  assert.ok(ids.every((id) => id.length <= 120));
  assert.deepEqual(ids, items(text).map(({ id }) => id));
  // Two calendars may hold one each, so the ids differ without the other in sight.
  const alone = (end: string) => items(calendar(vevent(`UID:${uid(end)}\nDTSTART;VALUE=DATE:20261223\nSUMMARY:Essay`)))[0].id;
  assert.notEqual(alone("1"), alone("2"));
  // What names a Canvas assignment comes first, so it is still read as one.
  assert.equal(read.find(({ title }) => title === "Essay")?.kind, "deadline");
});

test("the id of an occurrence leads to a later one of its series", () => {
  assert.equal(idLater("class-1@school/2026-12-23", 7), "class-1@school/2026-12-30");
  assert.equal(idLater("class-1@school/2026-12-23/2", 14), "class-1@school/2027-01-06/2");
  assert.equal(idLater("event-calendar-event-7", 7), "event-calendar-event-7");
});

test("a file that is not a calendar is refused", () => {
  for (const text of ["", "Hello", "<!DOCTYPE html><title>Log in</title>", "BEGIN:VCARD\r\nFN:Sam Lee\r\nEND:VCARD\r\n"]) {
    assert.equal(readCalendar(text, TWO_WEEKS), null, text);
  }
  assert.deepEqual(read(calendar()), {
    entries: new Map(), formerIds: new Map(), hasOwnId: false, id: undefined, isWhole: true, items: [],
    span: { startMs: Infinity, endMs: -Infinity }, unreadable: 0,
  });
});

test("a broken entry is counted and does not spoil the others", () => {
  const good = vevent("UID:good\nDTSTART:20261222T150000Z\nDTEND:20261222T160000Z\nSUMMARY:Good");
  const broken = [
    "UID:1\nSUMMARY:No start",
    "UID:1\nDTSTART:tomorrow\nSUMMARY:Not a date",
    "UID:1\nDTSTART:20261232T150000Z\nSUMMARY:December 32",
    "UID:1\nDTSTART:20261222T250000Z\nSUMMARY:25 o'clock",
    "UID:1\nDTSTART:20261222T150000Z\nDTEND:20261222T140000Z\nSUMMARY:Ends before it starts",
    "UID:1\nDTSTART:20261222T150000Z\nDURATION:long\nSUMMARY:Length unknown",
    "UID:1\nDTSTART:20261222T150000Z\nRRULE:FREQ=HOURLY\nSUMMARY:Every hour",
  ];
  for (const lines of broken) {
    const contents = read(calendar(good, vevent(lines), good.replaceAll("good", "too")));
    assert.deepEqual([contents.items.map(({ id }) => id), contents.unreadable], [["good", "too"], 1], lines);
  }
  // An entry that never ends, one that is cut off with the file, and a stray line.
  assert.deepEqual(read(calendar("BEGIN:VEVENT\nUID:1\nDTSTART:20261222T150000Z", good)).items.map(({ id }) => id), ["good"]);
  const cutOff = read(calendar(good, vevent("UID:2\nDTSTART:20261222T150000Z\nSUMMARY:Half")).split("SUMMARY:Half")[0]);
  assert.deepEqual([cutOff.items.map(({ id }) => id), cutOff.unreadable], [["good"], 1]);
  const stray = good.replace("SUMMARY", "DESCRIPTION:First line\nsecond line without a name\nSUMMARY");
  assert.deepEqual(read(calendar(stray)).items[0].title, "Good");
});

test("line ends, letter case and a byte order mark do not matter", () => {
  const text = calendar(vevent("UID:1\nDTSTART:20261222T150000Z\nDTEND:20261222T160000Z\nSUMMARY:Lab"));
  const expected = read(text);
  assert.equal(expected.items.length, 1);
  assert.deepEqual(read(text.replaceAll("\r\n", "\n")), expected);
  assert.deepEqual(read(text.replaceAll("\r\n", "\r")), expected);
  assert.deepEqual(read(`\uFEFF${text}`), expected);
  assert.deepEqual(read(text.replace("BEGIN:VEVENT", "begin:vevent").replace("SUMMARY", "Summary")), expected);
});
