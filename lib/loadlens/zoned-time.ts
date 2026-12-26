/**
 * Dates and times on a wall clock in one IANA time zone. A local date is
 * "YYYY-MM-DD", a local time "HH:MM", and an instant an ISO string or
 * milliseconds. Only Intl knows the zones' rules, so every offset comes from it.
 */

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/** A zone's clock, and how far it is ahead of UTC at the start of the UTC days that were asked for. */
type ZoneClock = { formatter: Intl.DateTimeFormat; dayStarts: Map<number, number> };

const clocks = new Map<string, ZoneClock>();

// A request names its zone and its dates, and a server that kept all of them would
// run out of memory. One week needs one zone and nine days.
const MOST_CLOCKS = 50;
const MOST_DAYS = 1_000;

function remember<Key, Value>(kept: Map<Key, Value>, key: Key, value: Value, most: number) {
  if (kept.size >= most) kept.clear();
  kept.set(key, value);
  return value;
}

function clockOf(timeZone: string): ZoneClock {
  return clocks.get(timeZone) ?? remember(clocks, timeZone, {
    formatter: new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }),
    dayStarts: new Map(),
  }, MOST_CLOCKS);
}

function toMs(instant: string | number) {
  return typeof instant === "number" ? instant : Date.parse(instant);
}

/** How far the clock is ahead of UTC at an instant, read from Intl. */
function readOffsetMs(ms: number, { formatter }: ZoneClock) {
  const parts = formatter.formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  const wall = Date.UTC(
    get("year"), get("month") - 1, get("day"),
    get("hour"), get("minute"), get("second"),
  );
  return wall - Math.floor(ms / 1_000) * 1_000;
}

/**
 * How far the zone's clock is ahead of UTC at an instant. Intl is slow, and a plan
 * asks for each quarter hour of a week. No zone changes its clock twice within a day,
 * so a day that starts and ends with the same offset has it throughout, and only on
 * a day with a change is Intl asked for the instant itself.
 */
function offsetMs(ms: number, timeZone: string) {
  const clock = clockOf(timeZone);
  const atStartOf = (day: number) =>
    clock.dayStarts.get(day) ?? remember(clock.dayStarts, day, readOffsetMs(day * DAY_MS, clock), MOST_DAYS);
  const day = Math.floor(ms / DAY_MS);
  const offset = atStartOf(day);
  return offset === atStartOf(day + 1) ? offset : readOffsetMs(ms, clock);
}

/** The instant's wall-clock reading in the zone, written as if it were UTC. */
function wallClockMs(instant: string | number, timeZone: string) {
  const ms = toMs(instant);
  return ms + offsetMs(ms, timeZone);
}

/** Whether Intl knows a time zone by this name. */
export function isTimeZone(name: string) {
  try {
    clockOf(name);
    return true;
  } catch {
    return false;
  }
}

/** The time zone if Intl knows it, or else UTC, so that no later call can throw. */
export function knownTimeZone(timeZone: string | undefined) {
  return timeZone && isTimeZone(timeZone) ? timeZone : "UTC";
}

/** The time zone that the browser is set to. */
export function browserTimeZone() {
  return knownTimeZone(new Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/** The zone's offset from UTC at an instant, in minutes, east positive. */
export function offsetMinutes(instant: string | number, timeZone: string) {
  return Math.round(offsetMs(toMs(instant), timeZone) / MINUTE_MS);
}

/** An instant written as the zone's local date and time with its offset. */
export function toZonedIso(instant: string | number, timeZone: string) {
  const ms = toMs(instant);
  const offset = offsetMinutes(ms, timeZone);
  const sign = offset < 0 ? "-" : "+";
  const size = Math.abs(offset);
  const hours = String(Math.floor(size / 60)).padStart(2, "0");
  const minutes = String(size % 60).padStart(2, "0");
  return `${new Date(ms + offset * MINUTE_MS).toISOString().slice(0, 19)}${sign}${hours}:${minutes}`;
}

/**
 * The instant at which the zone's clocks show the local date and time. A
 * time that clocks repeat when they fall back means its first occurrence. A
 * time that they skip when they spring forward moves on by the skipped hour,
 * so 2:30 AM becomes 3:30 AM.
 */
export function zonedIso(date: string, time: string, timeZone: string) {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const before = offsetMinutes(wall - DAY_MS, timeZone);
  const after = offsetMinutes(wall + DAY_MS, timeZone);
  const matches = [before, after]
    .map((offset) => wall - offset * MINUTE_MS)
    .filter((instant) => wallClockMs(instant, timeZone) === wall)
    .sort((left, right) => left - right);
  const instant = matches[0] ?? wall - before * MINUTE_MS;
  return toZonedIso(instant, timeZone);
}

/** The local date of an instant in the zone. */
export function localDate(instant: string | number, timeZone: string) {
  return new Date(wallClockMs(instant, timeZone)).toISOString().slice(0, 10);
}

/** The minutes after local midnight at which the zone's clocks show an instant. */
export function localMinuteOfDay(instant: string | number, timeZone: string) {
  const wall = new Date(wallClockMs(instant, timeZone));
  return wall.getUTCHours() * 60 + wall.getUTCMinutes();
}

function dateMs(date: string) {
  return Date.parse(`${date}T00:00:00Z`);
}

/** Whether a text is a local date that the calendar has. */
export function isDate(text: string) {
  const ms = dateMs(text);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === text;
}

/** Whether a text is a local time, from 00:00 to 23:59. */
export function isClockTime(text: string) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text);
}

/** The local date a number of days after a local date. */
export function addDays(date: string, days: number) {
  return new Date(dateMs(date) + days * DAY_MS).toISOString().slice(0, 10);
}

/** How many days after the first local date the second one is. */
export function daysBetween(from: string, to: string) {
  return (dateMs(to) - dateMs(from)) / DAY_MS;
}

/** The day of the week of a local date, from 0 for Monday to 6 for Sunday. */
export function weekdayIndex(date: string) {
  return (new Date(dateMs(date)).getUTCDay() + 6) % 7;
}

/** The Monday of the week that holds a local date. */
export function mondayOf(date: string) {
  return addDays(date, -weekdayIndex(date));
}

/** The seven local dates of the week that starts on a Monday. */
export function weekDates(monday: string) {
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** The zone's short name at an instant, such as "CDT", or "GMT+9" for a zone without one. */
export function zoneAbbreviation(instant: string | number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "short",
  }).formatToParts(new Date(toMs(instant)));
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}
