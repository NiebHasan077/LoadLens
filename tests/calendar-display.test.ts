import assert from "node:assert/strict";
import test from "node:test";
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  LATEST_EDITABLE_MINUTE,
  calendarHourMarks,
  drawnRange,
  formatCalendarHour,
  formatCalendarMinute,
  formatDay,
  formatTime,
  formatWeekday,
  openHalfHours,
  rangeEndMinute,
  weekRangeLabel,
  zoneLabel,
} from "../lib/loadlens/calendar-display.ts";
import { fromLocalInput, toLocalInput } from "../lib/loadlens/date-inputs.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";

const CHICAGO = "America/Chicago";
const week = (monday: string, timeZone = CHICAGO) => ({ dates: weekDates(monday), timeZone });

/** The minute of the day of a time such as "09:15". */
function minuteOf(time: string) {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

test("calendar spans 6 AM through midnight with correct boundary labels", () => {
  assert.equal(CALENDAR_START_MINUTE, 360);
  assert.equal(CALENDAR_END_MINUTE, 1440);
  assert.equal(CALENDAR_VISIBLE_MINUTES, 720);
  assert.equal(LATEST_EDITABLE_MINUTE, 1439);
  assert.deepEqual(calendarHourMarks(), Array.from({ length: 19 }, (_, index) => index + 6));
  assert.equal(formatCalendarHour(6), "6 AM");
  assert.equal(formatCalendarHour(12), "12 PM");
  assert.equal(formatCalendarHour(24), "12 AM");
  assert.equal(formatCalendarMinute(23 * 60 + 30), "11:30 PM");
  assert.equal(formatCalendarMinute(24 * 60), "12:00 AM");
});

test("an item is drawn inside the calendar, and at least half an hour tall", () => {
  const drawn = (start: string, end: string) => {
    const [startMinute, endMinute] = [start, end].map(minuteOf);
    const range = drawnRange({ startMinute, endMinute });
    return [range.startMinute, range.endMinute].map(formatCalendarMinute);
  };
  assert.deepEqual(drawn("09:00", "10:15"), ["9:00 AM", "10:15 AM"]);
  assert.deepEqual(drawn("09:00", "09:15"), ["9:00 AM", "9:30 AM"]);
  assert.deepEqual(drawn("05:00", "07:00"), ["6:00 AM", "7:00 AM"]);
  assert.deepEqual(drawn("04:00", "05:00"), ["6:00 AM", "6:30 AM"]);
  assert.deepEqual(drawn("22:00", "24:00"), ["10:00 PM", "12:00 AM"]);
});

test("a half hour can be pressed unless items cover all of it", () => {
  const all = openHalfHours([]);
  assert.equal(all.length, 36);
  assert.deepEqual([all[0], all[1], all[35]].map(formatCalendarMinute), ["6:00 AM", "6:30 AM", "11:30 PM"]);
  const covered = (...items: Array<[string, string]>) => {
    const open = openHalfHours(items.map(([start, end]) => ({ startMinute: minuteOf(start), endMinute: minuteOf(end) })));
    return all.filter((minute) => !open.includes(minute)).map(formatCalendarMinute);
  };
  // A class that ends at 10:15 leaves half of the half hour from 10:00.
  assert.deepEqual(covered(["09:00", "10:15"]), ["9:00 AM", "9:30 AM"]);
  assert.deepEqual(covered(["09:10", "10:00"]), ["9:30 AM"]);
  assert.deepEqual(covered(["09:15", "10:00"], ["08:45", "09:15"]), ["9:00 AM", "9:30 AM"]);
  assert.deepEqual(covered(["09:20", "10:00"], ["08:45", "09:15"]), ["9:30 AM"]);
  assert.deepEqual(covered(["06:00", "24:00"], ["12:00", "13:00"]).length, 36);
});

test("times and weekdays read in the week's time zone", () => {
  assert.equal(formatTime("2026-09-14T14:00:00Z", CHICAGO), "9:00 AM");
  assert.equal(formatTime("2026-12-14T14:00:00Z", CHICAGO), "8:00 AM");
  assert.equal(formatTime("2026-12-14T14:00:00Z", "Asia/Tokyo"), "11:00 PM");
  assert.equal(formatWeekday("2026-09-16T04:30:00Z", CHICAGO), "Tue");
  assert.equal(formatWeekday("2026-09-16T04:30:00Z", "Asia/Tokyo"), "Wed");
});

test("a date says its year when that is not this one", () => {
  // It is still 2026 in Chicago.
  const now = Date.parse("2027-01-01T04:00:00Z");
  assert.equal(formatDay("2026-12-23T14:00:00Z", CHICAGO, now), "Wed, Dec 23");
  assert.equal(formatDay("2027-01-01T05:59:00Z", CHICAGO, now), "Thu, Dec 31");
  assert.equal(formatDay("2027-01-01T06:00:00Z", CHICAGO, now), "Fri, Jan 1, 2027");
  assert.equal(formatDay("2025-09-14T14:00:00Z", CHICAGO, now), "Sun, Sep 14, 2025");
  assert.equal(formatDay("2027-01-01T06:00:00Z", CHICAGO, now + 2 * 60 * 60_000), "Fri, Jan 1");
});

test("an item that runs to or past midnight fills the rest of its day", () => {
  assert.equal(rangeEndMinute("2026-09-14T22:00:00-05:00", "2026-09-14T23:30:00-05:00", CHICAGO), 23 * 60 + 30);
  assert.equal(rangeEndMinute("2026-09-14T22:00:00-05:00", "2026-09-15T00:00:00-05:00", CHICAGO), CALENDAR_END_MINUTE);
  assert.equal(rangeEndMinute("2026-09-14T22:00:00-05:00", "2026-09-15T01:00:00-05:00", CHICAGO), CALENDAR_END_MINUTE);
});

test("the week's label names its dates and time zone", () => {
  assert.equal(weekRangeLabel(week("2026-09-14")), "September 14–20 · America/Chicago");
  assert.equal(weekRangeLabel(week("2026-12-28", "America/New_York")), "December 28 – January 3 · America/New York");
});

test("the corner of the calendar names both offsets in the week that clocks change", () => {
  assert.equal(zoneLabel(week("2026-09-14")), "CDT");
  assert.equal(zoneLabel(week("2026-12-21")), "CST");
  assert.equal(zoneLabel(week("2026-10-26")), "CDT/CST");
  assert.equal(zoneLabel(week("2027-03-08")), "CST/CDT");
});

test("date inputs show and read local times across a daylight saving change", () => {
  assert.equal(toLocalInput(null, CHICAGO), "");
  assert.equal(toLocalInput("2026-10-31T23:00:00Z", CHICAGO), "2026-10-31T18:00");
  assert.equal(toLocalInput("2026-11-02T00:00:00Z", CHICAGO), "2026-11-01T18:00");
  assert.equal(fromLocalInput("2026-10-31T18:00", CHICAGO), "2026-10-31T23:00:00.000Z");
  assert.equal(fromLocalInput("2026-11-01T18:00", CHICAGO), "2026-11-02T00:00:00.000Z");
  assert.equal(fromLocalInput("2026-12-21T09:00", "Asia/Kolkata"), "2026-12-21T03:30:00.000Z");
});
