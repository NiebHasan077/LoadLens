import assert from "node:assert/strict";
import test from "node:test";
import {
  addDays,
  daysBetween,
  localDate,
  localMinuteOfDay,
  mondayOf,
  weekDates,
  weekdayIndex,
  zoneAbbreviation,
  zonedIso,
} from "../lib/loadlens/zoned-time.ts";

const CHICAGO = "America/Chicago";

test("a local date and time becomes an instant with the zone's offset on that day", () => {
  assert.equal(zonedIso("2026-09-14", "08:00", CHICAGO), "2026-09-14T08:00:00-05:00");
  assert.equal(zonedIso("2026-12-21", "08:00", CHICAGO), "2026-12-21T08:00:00-06:00");
  assert.equal(zonedIso("2026-12-21", "09:00", "Asia/Kolkata"), "2026-12-21T09:00:00+05:30");
  assert.equal(zonedIso("2026-12-21", "09:00", "Australia/Adelaide"), "2026-12-21T09:00:00+10:30");
  assert.equal(zonedIso("2026-07-06", "09:00", "Australia/Adelaide"), "2026-07-06T09:00:00+09:30");
  assert.equal(zonedIso("2026-12-21", "23:45", "UTC"), "2026-12-21T23:45:00+00:00");
});

test("when clocks fall back, a repeated local time takes its first occurrence", () => {
  // In Chicago, 2:00 AM CDT on November 1, 2026 becomes 1:00 AM CST.
  assert.equal(zonedIso("2026-11-01", "00:30", CHICAGO), "2026-11-01T00:30:00-05:00");
  assert.equal(zonedIso("2026-11-01", "01:30", CHICAGO), "2026-11-01T01:30:00-05:00");
  assert.equal(zonedIso("2026-11-01", "02:30", CHICAGO), "2026-11-01T02:30:00-06:00");
  assert.equal(zonedIso("2026-11-01", "18:30", CHICAGO), "2026-11-01T18:30:00-06:00");
  // The second 1:30 AM is still November 1 at 1:30 local time.
  const second = Date.parse("2026-11-01T01:30:00-06:00");
  assert.equal(localDate(second, CHICAGO), "2026-11-01");
  assert.equal(localMinuteOfDay(second, CHICAGO), 90);
});

test("when clocks spring forward, a skipped local time moves forward by the gap", () => {
  // In Chicago, 2:00 AM CST on March 14, 2027 becomes 3:00 AM CDT.
  assert.equal(zonedIso("2027-03-14", "01:30", CHICAGO), "2027-03-14T01:30:00-06:00");
  assert.equal(zonedIso("2027-03-14", "02:30", CHICAGO), "2027-03-14T03:30:00-05:00");
  assert.equal(zonedIso("2027-03-14", "03:30", CHICAGO), "2027-03-14T03:30:00-05:00");
  assert.equal(zonedIso("2027-03-14", "18:30", CHICAGO), "2027-03-14T18:30:00-05:00");
});

test("every quarter hour of a week across each change maps back to its own local date and time", () => {
  for (const [monday, zone] of [
    ["2026-10-26", CHICAGO],
    ["2027-03-08", CHICAGO],
    ["2026-09-28", "Australia/Adelaide"],
    ["2027-03-22", "Europe/London"],
  ] as const) {
    for (const date of weekDates(monday)) {
      for (let minute = 0; minute < 24 * 60; minute += 15) {
        const time = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
        const instant = zonedIso(date, time, zone);
        const skipped = localMinuteOfDay(instant, zone) !== minute;
        if (skipped) {
          // Only the hour that a spring-forward change skips may move.
          assert.equal(localDate(instant, zone), date, `${zone} ${date} ${time}`);
          assert.ok(localMinuteOfDay(instant, zone) > minute, `${zone} ${date} ${time} moved back`);
          continue;
        }
        assert.equal(localDate(instant, zone), date, `${zone} ${date} ${time}`);
      }
    }
  }
});

test("a day on which clocks change is 25 or 23 hours long", () => {
  const length = (date: string) =>
    (Date.parse(zonedIso(addDays(date, 1), "00:00", CHICAGO)) - Date.parse(zonedIso(date, "00:00", CHICAGO))) / 3_600_000;
  assert.equal(length("2026-10-31"), 24);
  assert.equal(length("2026-11-01"), 25);
  assert.equal(length("2027-03-14"), 23);
});

test("the days between two dates count across months, years and clock changes", () => {
  assert.equal(daysBetween("2026-12-21", "2026-12-21"), 0);
  assert.equal(daysBetween("2026-12-27", "2027-01-03"), 7);
  assert.equal(daysBetween("2027-03-13", "2027-03-15"), 2);
  assert.equal(daysBetween("2027-01-03", "2026-12-27"), -7);
});

test("calendar dates add days across months and years, and weeks start on Monday", () => {
  assert.equal(addDays("2026-12-28", 5), "2027-01-02");
  assert.equal(addDays("2027-03-01", -1), "2027-02-28");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(weekdayIndex("2026-09-14"), 0);
  assert.equal(weekdayIndex("2026-09-20"), 6);
  assert.equal(mondayOf("2026-12-23"), "2026-12-21");
  assert.equal(mondayOf("2026-12-27"), "2026-12-21");
  assert.equal(mondayOf("2026-12-21"), "2026-12-21");
  assert.deepEqual(weekDates("2026-12-28"), [
    "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03",
  ]);
});

test("an instant's local date and minute follow the zone, not the computer", () => {
  const instant = "2026-12-22T05:30:00Z";
  assert.equal(localDate(instant, CHICAGO), "2026-12-21");
  assert.equal(localMinuteOfDay(instant, CHICAGO), 23 * 60 + 30);
  assert.equal(localDate(instant, "Asia/Tokyo"), "2026-12-22");
  assert.equal(localMinuteOfDay(instant, "Asia/Tokyo"), 14 * 60 + 30);
});

test("a zone's short name follows daylight saving time", () => {
  assert.equal(zoneAbbreviation("2026-09-14T12:00:00-05:00", CHICAGO), "CDT");
  assert.equal(zoneAbbreviation("2026-12-21T12:00:00-06:00", CHICAGO), "CST");
  assert.equal(zoneAbbreviation("2026-12-21T12:00:00Z", "UTC"), "UTC");
});
