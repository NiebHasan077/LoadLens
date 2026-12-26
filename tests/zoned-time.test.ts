import assert from "node:assert/strict";
import test from "node:test";
import {
  addDays,
  daysBetween,
  isTimeZone,
  localDate,
  localMinuteOfDay,
  mondayOf,
  offsetMinutes,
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

/** The zone's offset in minutes, asked from Intl for this instant alone. */
function offsetFromIntl(instant: number, timeZone: string) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" })
    .formatToParts(instant).find(({ type }) => type === "timeZoneName")?.value ?? "";
  const [, sign, hours, minutes] = /^GMT(?:([+-])(\d\d):(\d\d))?$/.exec(name) ?? assert.fail(name);
  return (sign === "-" ? -1 : 1) * (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) + 0;
}

test("the offset is Intl's own, also on the days around a change and for zones with rules of their own", () => {
  for (const [change, zone] of [
    ["2026-11-01T07:00Z", CHICAGO],
    ["2027-03-14T08:00Z", CHICAGO],
    ["2026-10-25T01:00Z", "Europe/Berlin"], // an hour after the day begins in UTC
    ["2026-10-03T15:30Z", "Australia/Lord_Howe"], // half an hour
    ["2010-03-14T03:31Z", "America/St_Johns"], // one minute past midnight there
    ["2011-12-30T10:00Z", "Pacific/Apia"], // a whole day
    ["2025-02-23T02:00Z", "Africa/Casablanca"], // for the month of Ramadan
    ["2026-12-21T00:00Z", "Asia/Kathmandu"], // 5 hours 45 minutes, and no change
  ] as const) {
    const at = Date.parse(change);
    const minutes = [-1441, -1440, -720, -31, -30, -15, -1, 0, 1, 15, 29, 30, 31, 60, 720, 1439, 1440, 1441];
    for (const instant of minutes.map((minute) => at + minute * 60_000)) {
      assert.equal(offsetMinutes(instant, zone), offsetFromIntl(instant, zone), `${zone} ${new Date(instant).toISOString()}`);
    }
    if (zone !== "Asia/Kathmandu") {
      assert.notEqual(offsetMinutes(at - 60_000, zone), offsetMinutes(at, zone), `${zone} changes at ${change}`);
    }
  }
});

test("Intl, which is slow, is asked for a zone's clock once a day and not once a quarter hour", (t) => {
  const reads = t.mock.method(Intl.DateTimeFormat.prototype, "formatToParts");
  const monday = Date.parse("2026-12-21T00:00Z");
  const week = Array.from({ length: 7 * 24 * 4 }, (_, index) => monday + index * 15 * 60_000);
  // No other test asks for this zone.
  assert.equal(new Set(week.map((instant) => localDate(instant, "America/Denver"))).size, 8);
  const asked = reads.mock.callCount();
  assert.ok(asked <= 8, `${asked} times`);
  week.forEach((instant) => localMinuteOfDay(instant, "America/Denver"));
  assert.equal(reads.mock.callCount(), asked);
});

test("what Intl said about a zone or a day is dropped once that is a lot, since a request can name any", (t) => {
  const formatters = t.mock.method(Intl, "DateTimeFormat");
  const reads = t.mock.method(Intl.DateTimeFormat.prototype, "formatToParts");
  const times = ({ mock }: typeof formatters | typeof reads, run: () => unknown) => {
    const before = mock.callCount();
    run();
    return mock.callCount() - before;
  };
  const [zone, ...others] = Intl.supportedValuesOf("timeZone");
  const readFirstDay = () => offsetMinutes(0, zone);

  assert.equal(times(formatters, readFirstDay), 1);
  assert.equal(times(reads, readFirstDay), 0);
  for (let day = 1; day <= 2_000; day += 1) offsetMinutes(day * 86_400_000, zone);
  assert.equal(times(reads, readFirstDay), 2);

  assert.equal(times(formatters, readFirstDay), 0);
  others.slice(0, 100).forEach(isTimeZone);
  assert.equal(times(formatters, readFirstDay), 1);
});

test("a zone's short name follows daylight saving time", () => {
  assert.equal(zoneAbbreviation("2026-09-14T12:00:00-05:00", CHICAGO), "CDT");
  assert.equal(zoneAbbreviation("2026-12-21T12:00:00-06:00", CHICAGO), "CST");
  assert.equal(zoneAbbreviation("2026-12-21T12:00:00Z", "UTC"), "UTC");
});
