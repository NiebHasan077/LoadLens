import { groupBy } from "./group-by.ts";
import type { PlannerWeek } from "./planner-week.ts";
import {
  addDays,
  localDate,
  localMinuteOfDay,
  weekdayIndex,
  zonedIso,
  zoneAbbreviation,
} from "./zoned-time.ts";

export const CALENDAR_START_MINUTE = 6 * 60;
export const CALENDAR_END_MINUTE = 24 * 60;
export const CALENDAR_VISIBLE_MINUTES = 12 * 60;
export const LATEST_EDITABLE_MINUTE = CALENDAR_END_MINUTE - 1;
const HALF_HOUR = 30;

export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The day of a local date, such as "Thursday". */
export function dayName(date: string) {
  return DAY_NAMES[weekdayIndex(date)];
}

/** Days that follow one another, as a model is told them: each with its name and its date. */
export function namedDays(first: string, count: number) {
  return Array.from({ length: count }, (_, index) => addDays(first, index)).map((date) => ({ name: dayName(date), date }));
}

export function calendarHourMarks() {
  return Array.from(
    { length: (CALENDAR_END_MINUTE - CALENDAR_START_MINUTE) / 60 + 1 },
    (_, index) => CALENDAR_START_MINUTE / 60 + index,
  );
}

/** A part of a day, in minutes since midnight. */
type MinuteRange = { startMinute: number; endMinute: number };

/** Where the calendar draws an item: inside its hours, and at least half an hour tall, so that it can be read and pressed. */
export function drawnRange({ endMinute, startMinute }: MinuteRange): MinuteRange {
  const start = Math.max(startMinute, CALENDAR_START_MINUTE);
  return {
    startMinute: start,
    endMinute: Math.max(Math.min(endMinute, CALENDAR_END_MINUTE), start + HALF_HOUR),
  };
}

/** The half hours of a day that a student can press, as nothing drawn there covers all of them. */
export function openHalfHours(drawn: readonly MinuteRange[]) {
  const inOrder = [...drawn].sort((left, right) => left.startMinute - right.startMinute);
  const halfHours = Array.from(
    { length: (CALENDAR_END_MINUTE - CALENDAR_START_MINUTE) / HALF_HOUR },
    (_, index) => CALENDAR_START_MINUTE + index * HALF_HOUR,
  );
  return halfHours.filter((start) => {
    const coveredUntil = inOrder.reduce(
      (covered, { endMinute, startMinute }) => startMinute <= covered ? Math.max(covered, endMinute) : covered,
      start,
    );
    return coveredUntil < start + HALF_HOUR;
  });
}

export function formatCalendarMinute(minute: number) {
  const minuteInDay = ((minute % CALENDAR_END_MINUTE) + CALENDAR_END_MINUTE) % CALENDAR_END_MINUTE;
  const hour = Math.floor(minuteInDay / 60);
  const minutes = minuteInDay % 60;
  const displayHour = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  return `${displayHour}:${minutes.toString().padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

export function formatCalendarHour(hour: number) {
  return formatCalendarMinute(hour * 60).replace(":00", "");
}

/** A length of time, such as "1h 30m". */
export function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder}m`;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

/** An instant's time of day in the zone, such as "9:00 AM". */
export function formatTime(value: string, timeZone: string) {
  return formatCalendarMinute(localMinuteOfDay(value, timeZone));
}

/** An instant's day of the week in the zone, such as "Wed". */
export function formatWeekday(value: string, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(new Date(value));
}

/** An instant's date in the zone, such as "Wed, Dec 23", and with the year when it is not this one. */
export function formatDay(value: string, timeZone: string, now = Date.now()) {
  const yearOf = (instant: string | number) => localDate(instant, timeZone).slice(0, 4);
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: yearOf(value) === yearOf(now) ? undefined : "numeric",
  }).format(new Date(value));
}

/** An instant's date and time of day in the zone, such as "Wed, Dec 23, 9:00 AM". */
export function formatDayAndTime(value: string, timeZone: string, now = Date.now()) {
  return `${formatDay(value, timeZone, now)}, ${formatTime(value, timeZone)}`;
}

/**
 * When something takes place, with its date, such as "Wed, Dec 23, 3:00 PM to 4:00 PM".
 * The end has a date of its own when it is on a later day, which midnight is not.
 */
export function dateAndTimes({ endAt, startAt }: { startAt: string; endAt: string }, timeZone: string, now = Date.now()) {
  const endsThatDay = localDate(startAt, timeZone) === localDate(Date.parse(endAt) - 1, timeZone);
  const end = endsThatDay ? formatTime(endAt, timeZone) : formatDayAndTime(endAt, timeZone, now);
  return `${formatDayAndTime(startAt, timeZone, now)} to ${end}`;
}

/** The time of day at which something begins and ends, such as "3:00 PM to 4:00 PM". */
export function clockTimes({ endAt, startAt }: { startAt: string; endAt: string }, timeZone: string) {
  return `${formatTime(startAt, timeZone)} to ${formatTime(endAt, timeZone)}`;
}

/** When something takes place on one day, such as "Wednesday, 3:00 PM to 4:00 PM". */
export function dayAndTimes(item: { startAt: string; endAt: string }, timeZone: string) {
  return `${dayName(localDate(item.startAt, timeZone))}, ${clockTimes(item, timeZone)}`;
}

/** When events take place, by day, with the days that share a time together: "Mon, Wed 9:00 AM–9:50 AM". */
export function timesLabel(events: ReadonlyArray<{ startAt: string; endAt: string }>, timeZone: string) {
  const byTime = groupBy(events, ({ startAt, endAt }) =>
    `${formatTime(startAt, timeZone)}–${formatTime(endAt, timeZone)}`);
  return [...byTime].map(([time, group]) => {
    const days = new Set(group.map(({ startAt }) => formatWeekday(startAt, timeZone)));
    return `${[...days].join(", ")} ${time}`;
  }).join("; ");
}

/** When weekly meetings take place, with the days that share a time together: "Mon/Wed · 9:00 AM–10:15 AM". */
export function meetingTimes(meetings: ReadonlyArray<MinuteRange & { day: number }>) {
  const byTime = groupBy(meetings, ({ startMinute, endMinute }) =>
    `${formatCalendarMinute(startMinute)}–${formatCalendarMinute(endMinute)}`);
  return [...byTime].map(([time, group]) =>
    `${group.map(({ day }) => DAY_NAMES[day].slice(0, 3)).join("/")} · ${time}`).join("; ");
}

/** Where an item ends on its own day: at its end time, or at midnight when it runs into the next day. */
export function rangeEndMinute(startAt: string, endAt: string, timeZone: string) {
  return localDate(startAt, timeZone) === localDate(endAt, timeZone)
    ? localMinuteOfDay(endAt, timeZone)
    : CALENDAR_END_MINUTE;
}

/** The week's dates, such as "September 14–20". */
export function weekDatesLabel({ dates }: PlannerWeek) {
  const [first, last] = [dates[0], dates[6]].map((date) => {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", day: "numeric" })
      .formatToParts(new Date(`${date}T00:00:00Z`));
    const get = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((part) => part.type === type)?.value ?? "";
    return { month: get("month"), day: get("day") };
  });
  return first.month === last.month
    ? `${first.month} ${first.day}–${last.day}`
    : `${first.month} ${first.day} – ${last.month} ${last.day}`;
}

/** The week's dates and time zone, such as "September 14–20 · America/Chicago". */
export function weekRangeLabel(week: PlannerWeek) {
  return `${weekDatesLabel(week)} · ${week.timeZone.replaceAll("_", " ")}`;
}

/** The zone's short name for the calendar, such as "CDT", or "CDT/CST" in a week when clocks change. */
export function zoneLabel({ dates, timeZone }: PlannerWeek) {
  const names = [dates[0], dates[6]].map((date) =>
    zoneAbbreviation(zonedIso(date, "12:00", timeZone), timeZone),
  );
  return [...new Set(names)].join("/");
}
