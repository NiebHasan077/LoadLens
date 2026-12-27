import {
  instantOf,
  parseCalendar,
  readDuration,
  readText,
  readTime,
  timesOf,
  valueOf,
  zonesOf,
  type CalendarTime,
  type Component,
  type Zones,
} from "./ical.ts";
import { groupBy } from "./group-by.ts";
import { LONGEST_TITLE } from "./planner-items.ts";
import { parseRepeatRule, repeatDates } from "./repeat-rule.ts";
import { stableHash } from "./scheduling-helpers.ts";
import { addDays, localDate, toZonedIso, zonedIso } from "./zoned-time.ts";

const DAY_MS = 24 * 60 * 60_000;
// With the date and the number that an id can end in, it stays under the 120
// characters that the Coach accepts. Outlook's UIDs alone have 112.
const LONGEST_UID = 100;
/** In bytes, far more than a student's calendar holds. A browser still reads it in about two seconds. */
export const LARGEST_CALENDAR = 15_000_000;

/** Something that a student's calendar says happens or is due. It enters no week until they confirm it. */
export type ImportedItem = {
  /** The same each time the calendar is read: its UID, with the date for one of a series. */
  id: string;
  title: string;
  /** What LoadLens knows its calendar by, once it has compared that with the week. */
  calendarId?: string;
} & (
  | {
    kind: "event";
    /** The UID that all events of one series share. */
    seriesId: string;
    startAt: string;
    endAt: string;
    /** Whether the calendar shows the time as free. */
    isFree: boolean;
  }
  /**
   * An all-day entry can be a holiday as well as something due that day, so
   * its deadline, the end of its last day, holds only if the student says so.
   */
  | { kind: "deadline" | "all-day"; deadlineAt: string }
);

/**
 * The days to read, both included, on the clocks of the student's time zone. A
 * series has a date for each week, so it can be read for fewer days, up to `seriesTo`.
 */
export type DaysToRead = { from: string; seriesTo?: string; to: string; timeZone: string };

/** What a calendar says of the entry with a UID: the rule or the dates of a series, a time of its own, or nothing that makes sense. */
type EntryKind = "series" | "single" | "unreadable";

/** What a calendar holds, as far as LoadLens reads it. */
export type Calendar = {
  /** What happens or is due on the days to read, in order of time. */
  items: ImportedItem[];
  /** How many entries make no sense. */
  unreadable: number;
  /** All its entries by UID, also those that are cancelled, done or on other days. */
  entries: ReadonlyMap<string, EntryKind>;
  /** Stands for the name that the calendar has given itself, if any. Two calendars can have the same. */
  id: string | undefined;
  /** False when the text breaks off, so that entries can be missing. */
  isWhole: boolean;
};

/** One time that an entry takes place, and the date that names it among the others. */
type Occurrence = { start: CalendarTime; startMs: number; date: string };

type Reader = Required<DaysToRead> & {
  /** The first midnight of the days to read, and the one after them. */
  startMs: number;
  endMs: number;
  zones: Zones;
};

function titleOf(entry: Component) {
  const title = readText(valueOf(entry, "SUMMARY") ?? "") || "Untitled";
  if (title.length <= LONGEST_TITLE) return title;
  return `${title.slice(0, LONGEST_TITLE - 1).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

function uidOf(entry: Component) {
  const uid = valueOf(entry, "UID") || `${titleOf(entry)}/${valueOf(entry, "DTSTART") ?? valueOf(entry, "DUE") ?? ""}`;
  return uid.length <= LONGEST_UID ? uid : `${uid.slice(0, LONGEST_UID - 8)}~${stableHash(uid)}`;
}

/** What a calendar holds of the entry behind an item's id, or undefined when it does not have it. */
export function entryOf(id: string, { entries }: Pick<Calendar, "entries">) {
  // An id can end in a date and a number. So can a calendar's own UID, which is looked for first.
  const withoutNumber = id.replace(/\/\d+$/, "");
  return [id, withoutNumber, withoutNumber.replace(/\/\d{4}-\d{2}-\d{2}$/, "")]
    .map((uid) => entries.get(uid))
    .find((kind) => kind !== undefined);
}

/** The id of the one that many days later in the same series, or the same id for an entry of its own. */
export function idLater(id: string, days: number) {
  return id.replace(/\/(\d{4}-\d{2}-\d{2})(?=(\/\d+)?$)/, (match, date: string) =>
    // A calendar's own UID can end in what only looks like a date.
    Number.isFinite(Date.parse(date)) ? `/${addDays(date, days)}` : match);
}

function occurrenceAt(start: CalendarTime, { timeZone, zones }: Reader): Occurrence {
  const startMs = instantOf(start, zones, timeZone);
  return { start, startMs, date: start.time ? localDate(startMs, timeZone) : start.date };
}

/** Whether two times mean the same one of a series. One of them may give only the date. */
function isSameOccurrence(left: Occurrence, right: Occurrence) {
  return left.start.time && right.start.time ? left.startMs === right.startMs : left.start.date === right.start.date;
}

const clockMs = ({ date, time }: CalendarTime) => Date.parse(`${date}T${time ?? "00:00"}:00Z`);

/** The time a number of milliseconds later on the same clocks, also when they change in between. */
function later(from: CalendarTime, ms: number): CalendarTime {
  const reading = new Date(clockMs(from) + ms).toISOString();
  return { ...from, date: reading.slice(0, 10), time: from.time && reading.slice(11, 16) };
}

/** How long an event lasts on its clocks, with whole days for an all-day one, or null when that makes no sense. */
function lengthOf(event: Component, start: CalendarTime, { timeZone, zones }: Reader) {
  const end = timesOf(event, "DTEND")?.[0];
  const duration = valueOf(event, "DURATION");
  if (event.properties.has("DTEND") ? !end : duration !== undefined && readDuration(duration) === null) return null;
  const isOnSameClocks = start.time === null || start.zone === end?.zone;
  const length = !end
    ? readDuration(duration ?? "PT0S")!
    : isOnSameClocks
      ? clockMs(end) - clockMs(start)
      : instantOf(end, zones, timeZone) - instantOf(start, zones, timeZone);
  if (length < 0) return null;
  return start.time === null ? Math.max(Math.ceil(length / DAY_MS), 1) * DAY_MS : length;
}

/** Whether an entry of this length that starts then can touch the days to read, wherever its clocks are. */
function isNear({ date }: CalendarTime, length: number, { from, to }: DaysToRead) {
  return date <= addDays(to, 1) && date >= addDays(from, -1 - Math.ceil(length / DAY_MS));
}

/** The times that a series takes place near the days to read, or null when its rule makes no sense. */
function seriesOf(event: Component, changes: Component[], start: CalendarTime, length: number, reader: Reader) {
  const extra = timesOf(event, "RDATE");
  const left = timesOf(event, "EXDATE");
  const changed = changes.map((change) => timesOf(change, "RECURRENCE-ID"));
  if (!extra || !left) return null;

  const near = (times: CalendarTime[]) =>
    times.filter((time) => isNear(time, length, reader)).map((time) => occurrenceAt(time, reader));

  const ruleText = valueOf(event, "RRULE");
  let repeated = [start];
  if (ruleText) {
    const from = addDays(reader.from, -1 - Math.ceil(length / DAY_MS));
    const to = addDays(reader.seriesTo, 1);
    if (start.date > to) return [];
    const rule = parseRepeatRule(ruleText);
    if (!rule) return null;
    const until = rule.until ? readTime(rule.until, start.zone) : null;
    if (rule.until && !until) return null;
    const last = until && occurrenceAt(until, reader);
    repeated = repeatDates(rule, start.date, from, to)
      .map((date) => ({ ...start, date }))
      .filter((time) => !last || (time.time && last.start.time
        ? occurrenceAt(time, reader).startMs <= last.startMs
        : time.date <= last.start.date));
  }
  const exceptions = near([...left, ...changed.flatMap((times) => times ?? [])]);
  return near([...repeated, ...extra]).filter((occurrence, index, all) =>
    !exceptions.some((exception) => isSameOccurrence(occurrence, exception))
    && all.findIndex((other) => isSameOccurrence(occurrence, other)) === index);
}

/** Canvas writes an assignment due at 11:59 PM as an all-day event on that date. */
function isCanvasAssignment(uid: string) {
  return /^event-(sub-)?assignment-/.test(uid);
}

type Details = { id: string; isFree: boolean; length: number; seriesId: string; title: string };

/** One occurrence as an Imported Item, or nothing when it does not touch the days to read. */
function itemsAt({ start, startMs }: Occurrence, details: Details, reader: Reader): ImportedItem[] {
  const { id, isFree, length, seriesId, title } = details;
  const { from, timeZone, to, zones } = reader;
  const end = later(start, length);
  if (start.time === null) {
    const lastDate = addDays(end.date, -1);
    if (start.date > to || lastDate < from) return [];
    const kind = isCanvasAssignment(seriesId) ? "deadline" : "all-day";
    return [{ kind, id, title, deadlineAt: zonedIso(lastDate, "23:59", timeZone) }];
  }

  const endMs = instantOf(end, zones, timeZone);
  if (startMs >= reader.endMs || Math.max(endMs, startMs + 1) <= reader.startMs) return [];
  if (length === 0) return [{ kind: "deadline", id, title, deadlineAt: toZonedIso(startMs, timeZone) }];
  if (length >= DAY_MS) {
    return [{ kind: "all-day", id, title, deadlineAt: zonedIso(localDate(endMs - 1, timeZone), "23:59", timeZone) }];
  }
  return [{
    kind: "event",
    id,
    seriesId,
    title,
    startAt: toZonedIso(startMs, timeZone),
    endAt: toZonedIso(endMs, timeZone),
    isFree,
  }];
}

function isSeries({ properties }: Component) {
  return properties.has("RRULE") || properties.has("RDATE");
}

/** The items of an event on the days to read, or null when it makes no sense. */
function readEvent(event: Component, changes: Component[], reader: Reader): ImportedItem[] | null {
  if (valueOf(event, "STATUS")?.toUpperCase() === "CANCELLED") return [];
  const start = timesOf(event, "DTSTART")?.[0];
  const changedFrom = timesOf(event, "RECURRENCE-ID");
  const length = start ? lengthOf(event, start, reader) : null;
  if (!start || !changedFrom || length === null) return null;

  const seriesId = uidOf(event);
  const isFree = valueOf(event, "TRANSP")?.toUpperCase() === "TRANSPARENT";
  const details = { isFree, length, seriesId, title: titleOf(event) };
  const idOn = (date: string) => `${seriesId}/${date}`;
  if (changedFrom.length === 0 && isSeries(event)) {
    return seriesOf(event, changes, start, length, reader)?.flatMap((occurrence) =>
      itemsAt(occurrence, { ...details, id: idOn(occurrence.date) }, reader)) ?? null;
  }
  if (!isNear(start, length, reader)) return [];
  const id = changedFrom.length > 0 ? idOn(occurrenceAt(changedFrom[0], reader).date) : seriesId;
  return itemsAt(occurrenceAt(start, reader), { ...details, id }, reader);
}

/** A to-do that is still open and says when it is due, or null when that makes no sense. */
function readToDo(todo: Component, reader: Reader): ImportedItem[] | null {
  if (/^(COMPLETED|CANCELLED)$/i.test(valueOf(todo, "STATUS") ?? "")) return [];
  const due = timesOf(todo, "DUE");
  if (!due) return null;
  const id = uidOf(todo);
  const details = { id, isFree: false, length: 0, seriesId: id, title: titleOf(todo) };
  return due.slice(0, 1).filter((time) => isNear(time, 0, reader)).flatMap((time) =>
    itemsAt(occurrenceAt({ ...time, time: time.time ?? "23:59" }, reader), details, reader));
}

const momentOf = (item: ImportedItem) => item.kind === "event" ? item.startAt : item.deadlineAt;

/** The items, each with an id of its own. Some files give several events one UID, or hold one twice. */
function withOwnIds(items: ImportedItem[]) {
  const byId = new Map<string, ImportedItem>();
  for (const item of items) {
    const isCopy = (other: ImportedItem) => other.title === item.title && momentOf(other) === momentOf(item);
    let id = item.id;
    for (let place = 2; byId.has(id) && !isCopy(byId.get(id)!); place += 1) id = `${item.id}/${place}`;
    if (!byId.has(id)) byId.set(id, { ...item, id });
  }
  return [...byId.values()];
}

/** What is known of the entries that share a UID, as a series and its changed dates do. */
function kindOf(entries: Array<{ entry: Component; found: ImportedItem[] | null }>): EntryKind {
  if (entries.some(({ found }) => found === null)) return "unreadable";
  return entries.some(({ entry }) => isSeries(entry)) ? "series" : "single";
}

/**
 * Reads a calendar file or feed for the days to read, or returns null when the
 * text is no calendar. The student decides what of it enters a week.
 */
export function readCalendar(text: string, days: DaysToRead): Calendar | null {
  const calendars = parseCalendar(text);
  if (!calendars) return null;
  const components = calendars.flatMap(({ parts }) => parts);
  const midnight = (date: string) => Date.parse(zonedIso(date, "00:00", days.timeZone));
  const reader = {
    seriesTo: days.to,
    ...days,
    startMs: midnight(days.from),
    endMs: midnight(addDays(days.to, 1)),
    zones: zonesOf(components),
  };
  const events = components.filter(({ name }) => name === "VEVENT");
  const changesByUid = groupBy(events.filter(({ properties }) => properties.has("RECURRENCE-ID")), uidOf);

  const read = components.filter(({ name }) => name === "VEVENT" || name === "VTODO").map((entry) => {
    if (!entry.isComplete) return { entry, found: null };
    return {
      entry,
      found: entry.name === "VTODO" ? readToDo(entry, reader) : readEvent(entry, changesByUid.get(uidOf(entry)) ?? [], reader),
    };
  });
  const items = withOwnIds(read.flatMap(({ found }) => found ?? []));
  const name = calendars.map((calendar) => valueOf(calendar, "X-WR-CALNAME") || valueOf(calendar, "NAME") || "").join("\n").trim();
  return {
    items: items.sort((left, right) => Date.parse(momentOf(left)) - Date.parse(momentOf(right))),
    unreadable: read.filter(({ found }) => found === null).length,
    entries: new Map([...groupBy(read, ({ entry }) => uidOf(entry))].map(([uid, entries]) => [uid, kindOf(entries)])),
    id: name ? stableHash(name) : undefined,
    isWhole: calendars.every(({ isComplete }) => isComplete),
  };
}
