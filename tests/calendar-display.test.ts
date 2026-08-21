import assert from "node:assert/strict";
import test from "node:test";
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  LATEST_EDITABLE_MINUTE,
  calendarHourMarks,
  formatCalendarHour,
  formatCalendarMinute,
} from "../lib/loadlens/calendar-display.ts";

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
