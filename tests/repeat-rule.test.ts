import assert from "node:assert/strict";
import test from "node:test";
import { parseRepeatRule, repeatDates } from "../lib/loadlens/repeat-rule.ts";

function dates(rule: string, first: string, from: string, to: string) {
  const parsed = parseRepeatRule(rule);
  assert.ok(parsed, `${rule} is not read`);
  return repeatDates(parsed, first, from, to);
}

test("a class repeats on its weekdays, and only from its first date on", () => {
  const rule = "FREQ=WEEKLY;BYDAY=MO,WE,FR";
  assert.deepEqual(dates(rule, "2026-08-24", "2026-12-21", "2026-12-27"), ["2026-12-21", "2026-12-23", "2026-12-25"]);
  assert.deepEqual(dates(rule, "2026-12-23", "2026-12-21", "2026-12-27"), ["2026-12-23", "2026-12-25"]);
  assert.deepEqual(dates("FREQ=WEEKLY", "2026-12-01", "2026-12-21", "2026-12-27"), ["2026-12-22"]);
});

test("an interval counts from the first date, and weeks from the day they start on", () => {
  assert.deepEqual(dates("FREQ=DAILY;INTERVAL=3", "2026-12-20", "2026-12-21", "2026-12-27"), ["2026-12-23", "2026-12-26"]);
  // The example of RFC 5545, section 3.3.10: the same rule with weeks from Monday or from Sunday.
  const everySecondWeek = "FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=";
  assert.deepEqual(dates(`${everySecondWeek}MO`, "1997-08-05", "1997-08-01", "1997-12-31"),
    ["1997-08-05", "1997-08-10", "1997-08-19", "1997-08-24"]);
  assert.deepEqual(dates(`${everySecondWeek}SU`, "1997-08-05", "1997-08-01", "1997-12-31"),
    ["1997-08-05", "1997-08-17", "1997-08-19", "1997-08-31"]);
});

test("a count ends the repetition, also for dates before the ones asked for", () => {
  assert.deepEqual(dates("FREQ=WEEKLY;COUNT=3;BYDAY=TU,TH", "2026-12-17", "2026-12-21", "2027-01-31"), ["2026-12-22", "2026-12-24"]);
  assert.deepEqual(dates("FREQ=WEEKLY;COUNT=3", "2026-11-03", "2026-12-21", "2026-12-27"), []);
});

test("months and years repeat by day of the month, by weekday, or by position", () => {
  const december = ["2026-12-01", "2026-12-31"] as const;
  assert.deepEqual(dates("FREQ=MONTHLY", "2026-09-15", ...december), ["2026-12-15"]);
  assert.deepEqual(dates("FREQ=MONTHLY", "2026-08-31", "2026-09-01", "2026-12-31"), ["2026-10-31", "2026-12-31"]);
  assert.deepEqual(dates("FREQ=MONTHLY;BYMONTHDAY=-1", "2026-01-31", "2026-02-01", "2026-04-30"), ["2026-02-28", "2026-03-31", "2026-04-30"]);
  assert.deepEqual(dates("FREQ=MONTHLY;BYDAY=2TU,-1FR", "2026-01-13", ...december), ["2026-12-08", "2026-12-25"]);
  assert.deepEqual(dates("FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1", "2026-01-30", ...december), ["2026-12-31"]);
  assert.deepEqual(dates("FREQ=YEARLY", "2003-12-24", ...december), ["2026-12-24"]);
  assert.deepEqual(dates("FREQ=YEARLY;BYMONTH=11;BYDAY=4TH", "2020-11-26", "2026-11-01", "2027-11-30"), ["2026-11-26", "2027-11-25"]);
  assert.deepEqual(dates("FREQ=YEARLY;BYDAY=1MO", "2025-01-06", "2026-01-01", "2026-12-31"), ["2026-01-05"]);
  assert.deepEqual(dates("FREQ=YEARLY", "2024-02-29", "2025-01-01", "2028-12-31"), ["2028-02-29"]);
});

test("a rule that never comes true ends at the last date asked for", () => {
  assert.deepEqual(dates("FREQ=DAILY;BYMONTH=2;BYMONTHDAY=31", "2020-01-01", "2026-12-21", "2026-12-27"), []);
  assert.deepEqual(dates("FREQ=YEARLY;COUNT=5;BYMONTH=2;BYMONTHDAY=30", "2020-01-01", "2026-12-21", "2026-12-27"), []);
});

test("the end date of a rule is handed on, and a rule that is not understood is refused", () => {
  assert.equal(parseRepeatRule("FREQ=WEEKLY;UNTIL=20261211T235959Z")?.until, "20261211T235959Z");
  assert.equal(parseRepeatRule("freq=weekly;byday=mo")?.frequency, "WEEKLY");
  for (const rule of [
    "",
    "BYDAY=MO",
    "FREQ=SOMETIMES",
    "FREQ=HOURLY",
    "FREQ=WEEKLY;INTERVAL=0",
    "FREQ=WEEKLY;INTERVAL=two",
    "FREQ=WEEKLY;COUNT=-1",
    "FREQ=WEEKLY;BYDAY=XX",
    "FREQ=WEEKLY;BYDAY=2MO",
    "FREQ=MONTHLY;BYMONTHDAY=32",
    "FREQ=YEARLY;BYMONTH=13",
    "FREQ=YEARLY;BYWEEKNO=20",
    "FREQ=DAILY;BYHOUR=9,10",
  ]) {
    assert.equal(parseRepeatRule(rule), null, rule);
  }
});
