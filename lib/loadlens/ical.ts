import { parseRepeatRule, repeatDates, type RepeatRule } from "./repeat-rule.ts";
import { addDays, isTimeZone, zonedIso } from "./zoned-time.ts";

// The iCalendar format (RFC 5545) of .ics files and calendar feeds: lines of
// "NAME;PARAMETER=value:value" between BEGIN and END lines. Files in the wild
// break its rules, so a line or an entry that makes no sense is passed over
// and does not spoil the rest.

/** One line of a calendar file. */
export type Property = { parameters: Map<string, string>; value: string };

/** An event, a to-do or a time zone, with the lines that LoadLens reads. */
export type Component = {
  name: string;
  properties: Map<string, Property[]>;
  parts: Component[];
  /** False for one that was still open where the file ended or the next one began. */
  isComplete: boolean;
};

/**
 * A date, or a date and time on the clocks of a zone: "UTC", a name that the
 * file uses, or null for wherever the reader is.
 */
export type CalendarTime = { date: string; time: string | null; zone: string | null };

/** The lines that LoadLens reads. All others, such as descriptions, are dropped at once. */
const NAMES_READ = new Set([
  "BEGIN", "END", "UID", "SUMMARY", "STATUS", "TRANSP",
  "DTSTART", "DTEND", "DUE", "DURATION", "RRULE", "RDATE", "EXDATE", "RECURRENCE-ID",
  "TZID", "TZOFFSETFROM", "TZOFFSETTO",
]);
const ENTRIES = new Set(["VEVENT", "VTODO", "VTIMEZONE"]);

const LINE = /^([\w-]+)((?:;[\w-]+=(?:"[^"]*"|[^";:])*)*):([^]*)$/;
const PARAMETER = /;([\w-]+)=((?:"[^"]*"|[^";:])*)/g;

function readLine(line: string) {
  const name = /^[\w-]+/.exec(line)?.[0].toUpperCase();
  if (!name || !NAMES_READ.has(name)) return null;
  const [, , parameters, value] = LINE.exec(line) ?? [];
  if (value === undefined) return null;
  return {
    name,
    value,
    parameters: new Map([...parameters.matchAll(PARAMETER)]
      .map(([, key, text]) => [key.toUpperCase(), text.replaceAll('"', "")])),
  };
}

/** The events, to-dos and time zones of a calendar file, or null when it is no calendar. */
export function parseCalendar(text: string): Component[] | null {
  const newComponent = (name: string): Component =>
    ({ name, properties: new Map(), parts: [], isComplete: false });
  const root = newComponent("");
  const open = [root];
  // A line that begins with a space goes on from the one before.
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  for (const line of lines) {
    const property = readLine(line);
    if (!property) continue;
    const { name, ...rest } = property;
    if (name === "BEGIN") {
      const part = newComponent(rest.value.trim().toUpperCase());
      // Entries do not hold one another, so one that is still open has lost its end.
      const unfinished = ENTRIES.has(part.name) ? open.findIndex((component) => ENTRIES.has(component.name)) : -1;
      if (unfinished > 0) open.length = unfinished;
      open[open.length - 1].parts.push(part);
      open.push(part);
    } else if (name === "END") {
      const ended = open.findLastIndex((component) => component.name === rest.value.trim().toUpperCase());
      if (ended <= 0) continue;
      open[ended].isComplete = true;
      open.length = ended;
    } else {
      const { properties } = open[open.length - 1];
      properties.set(name, [...properties.get(name) ?? [], rest]);
    }
  }
  const calendars = root.parts.filter(({ name }) => name === "VCALENDAR");
  return calendars.length > 0 ? calendars.flatMap(({ parts }) => parts) : null;
}

export function valueOf(component: Component, name: string) {
  return component.properties.get(name)?.[0].value.trim();
}

/** A text value as the student should read it, on one line. */
export function readText(value: string) {
  return value
    .replace(/\\([\\;,n])/gi, (_, character: string) => character.toLowerCase() === "n" ? " " : character)
    .replace(/\s+/g, " ")
    .trim();
}

function isDate(date: string) {
  const ms = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

const TIME = /^(\d{4})(\d\d)(\d\d)(?:T([01]\d|2[0-3])([0-5]\d)(?:\d\d)?(Z)?)?$/i;

export function readTime(value: string, zone: string | null): CalendarTime | null {
  const [, year, month, day, hour, minute, utc] = TIME.exec(value.trim()) ?? [];
  const date = `${year}-${month}-${day}`;
  if (!year || !isDate(date)) return null;
  return { date, time: hour ? `${hour}:${minute}` : null, zone: utc ? "UTC" : zone };
}

/** The times that the lines with this name give, or null when one of them is no time. */
export function timesOf(component: Component, name: string) {
  const times = (component.properties.get(name) ?? []).flatMap(({ parameters, value }) =>
    // A period, "start/end", counts from its start.
    value.split(",").map((item) => readTime(item.split("/")[0], parameters.get("TZID") ?? null)));
  return times.every((time) => time !== null) ? times : null;
}

/** The milliseconds of a duration such as "PT1H30M" or "P1D", or null when it is none. */
export function readDuration(value: string) {
  const [, weeks, days, hours, minutes, seconds] =
    /^\+?P(?=.)(?:(\d+)W)?(?:(\d+)D)?(?:T(?=.)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(value) ?? [];
  const amounts = [weeks, days, hours, minutes, seconds];
  if (amounts.every((amount) => amount === undefined)) return null;
  const [week, day, hour, minute, second] = amounts.map((amount) => Number(amount ?? 0));
  return ((((week * 7 + day) * 24 + hour) * 60 + minute) * 60 + second) * 1000;
}

/** One of the ways that a zone's clocks change, such as to summer time each March. */
type ClockChange = {
  first: CalendarTime;
  others: CalendarTime[];
  rule: RepeatRule | null;
  minutesBefore: number;
  minutesAfter: number;
};
export type Zones = Map<string, ClockChange[]>;

function readOffset(value: string | undefined) {
  const [, sign, hours, minutes] = /^([+-])(\d\d)(\d\d)/.exec(value ?? "") ?? [];
  return sign ? Number(`${sign}1`) * (Number(hours) * 60 + Number(minutes)) : null;
}

/** The time zones that a calendar file explains, by the names it gives them. */
export function zonesOf(components: Component[]): Zones {
  return new Map(components.filter(({ name }) => name === "VTIMEZONE").map((zone) => [
    valueOf(zone, "TZID") ?? "",
    zone.parts.flatMap((part): ClockChange[] => {
      const first = timesOf(part, "DTSTART")?.[0];
      const minutesBefore = readOffset(valueOf(part, "TZOFFSETFROM"));
      const minutesAfter = readOffset(valueOf(part, "TZOFFSETTO"));
      if (!first || minutesBefore === null || minutesAfter === null) return [];
      const rule = parseRepeatRule(valueOf(part, "RRULE") ?? "");
      return [{ first, others: timesOf(part, "RDATE") ?? [], rule, minutesBefore, minutesAfter }];
    }),
  ]));
}

/** The latest local time up to `moment` at which this change took place, both as "YYYY-MM-DDTHH:MM". */
function latestChange({ first, others, rule }: ClockChange, moment: string) {
  const onDate = (date: string) => `${date}T${first.time ?? "00:00"}`;
  const until = rule?.until && readTime(rule.until, null)?.date;
  const last = until && until < moment.slice(0, 10) ? until : moment.slice(0, 10);
  // The rules name one day a year, so the last two years hold the latest.
  const repeated = rule ? repeatDates(rule, first.date, addDays(last, -2 * 366), last) : [];
  return [first.date, ...others.map(({ date }) => date), ...repeated]
    .map(onDate)
    .filter((change) => change <= moment)
    .sort()
    .at(-1);
}

/** How many minutes ahead of UTC the clocks of a zone in the file are, at a time on those clocks. */
function offsetAt(changes: ClockChange[], date: string, time: string) {
  const latest = changes
    .map((change) => ({ change, at: latestChange(change, `${date}T${time}`) ?? "" }))
    .sort((left, right) => left.at < right.at ? 1 : -1)[0];
  return latest.at ? latest.change.minutesAfter : latest.change.minutesBefore;
}

/**
 * The instant of a time in the file. The browser knows most zones by name, and
 * better than a file explains them. A zone that neither knows is taken to be
 * the student's, as is a time without one.
 */
export function instantOf({ date, time, zone }: CalendarTime, zones: Zones, studentZone: string) {
  const clock = time ?? "00:00";
  const known = zone !== null && isTimeZone(zone) ? zone : null;
  const changes = known || zone === null ? undefined : zones.get(zone);
  return changes?.length
    ? Date.parse(`${date}T${clock}:00Z`) - offsetAt(changes, date, clock) * 60_000
    : Date.parse(zonedIso(date, clock, known ?? studentZone));
}
