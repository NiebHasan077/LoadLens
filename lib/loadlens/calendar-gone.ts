import { entryOf, seriesIn, type Calendar, type ImportedItem } from "./calendar-file.ts";
import type { WeekItem, WeekItems } from "./calendar-import.ts";
import { idIn, isAtItsTime, momentsOf, timeOf, timesOf } from "./calendar-match.ts";
import { groupBy } from "./group-by.ts";
import { repeatsWeekly } from "./new-week.ts";
import type { PlannerWeek } from "./planner-week.ts";
import type { FixedEvent } from "./types.ts";
import { eventsWithCancelled } from "./week-events.ts";
import { addDays, localDate, toZonedIso, weekdayIndex, zonedIso } from "./zoned-time.ts";

// What the week has from a calendar that has it no longer. An entry can be
// missing for other reasons: this is another calendar, it covers other days, its
// text breaks off, or the same work is there as a new entry. So an item counts as
// gone only when the calendar shows that it was its own, and that it would still
// tell of it.

/** Canvas sends at most this many entries, so a calendar with as many can lack some. */
const MOST_CANVAS_ENTRIES = 1000;

/** A calendar beside the week that it is read for. */
export type Comparison = {
  calendar: Calendar;
  current: WeekItems;
  isCanvas: boolean;
  /** The items of the week that the calendar has too, by the ids that they have there. */
  matches: ReadonlyMap<string, WeekItem>;
  /** What the calendar holds and the week does not. */
  newItems: readonly ImportedItem[];
  week: PlannerWeek;
};

/** An item of the week with another time in its calendar. */
export type Change = { current: WeekItem; item: ImportedItem };

/** What the week has and its calendar has no longer. */
export type Gone = {
  item: WeekItem;
  /** Whether it is a class or work shift that the week after has again. */
  comesAgain: boolean;
  /**
   * Why it may not be gone after all: a new deadline of the calendar can be the same
   * work, or this can be another calendar of the same name.
   */
  doubt: "new-deadline" | "other-calendar" | null;
  /** The item whose missing makes this one leave, which is the item itself for most. */
  because: WeekItem;
  /** The entry of a date that is over, which the calendar still has of a class that it has no more ahead. */
  entry?: ImportedItem;
};

/** The items that came from a calendar, with the id and the time that they had in it. */
function importedOf(calendar: Calendar, items: readonly WeekItem[]) {
  return items.flatMap((item) => {
    const { calendarId, externalTime, kind } = item.source;
    const externalId = idIn(calendar, item);
    if (kind !== "calendar" || !externalId || !externalTime) return [];
    const [startMs, endMs = startMs] = externalTime.split("/").map((time) => Date.parse(time));
    return [{ calendarId, endMs, externalId, item, startMs }];
  });
}
type Imported = ReturnType<typeof importedOf>[number];

function allImported(calendar: Calendar, week: WeekItems) {
  return importedOf(calendar, [...eventsWithCancelled(week), ...week.drafts, ...week.tasks]);
}

/**
 * Whether the week has something from a calendar of this name, and whether this is that
 * calendar. Two of them can share an invitation, so a file without an id of its own must
 * still hold half of what the week has, where a series counts once, and one of two leaves
 * a doubt. The Canvas calendar is the student's own.
 */
function compareNames({ calendar, current, isCanvas, matches }: Comparison) {
  const imported = allImported(calendar, current)
    .filter(({ calendarId }) => calendarId !== undefined && calendarId === calendar.id);
  const isEntry = ({ externalId }: Imported) => entryOf(externalId, calendar) !== undefined;
  const series = [...groupBy(imported, ({ externalId }) => seriesIn(externalId)).values()];
  const heldCount = series.filter((dates) => dates.some(isEntry)).length;
  const held = new Set(matches.values());
  return {
    isNew: imported.length === 0,
    isSame: isCanvas
      ? imported.some((one) => held.has(one.item) || isEntry(one))
      : imported.length > 0 && (calendar.hasOwnId || heldCount * 2 >= series.length),
    isInDoubt: !isCanvas && !calendar.hasOwnId && heldCount === 1 && series.length === 2,
  };
}

/**
 * What to remember a calendar by, with the items that the week takes from it. Two
 * calendars can have one name, as many are called "Home" or "Calendar" at first. The
 * second gets nothing, so that neither is taken for the other.
 */
export function calendarIdFor(comparison: Comparison) {
  const { isInDoubt, isNew, isSame } = compareNames(comparison);
  return isNew || (isSame && !isInDoubt) ? comparison.calendar.id : undefined;
}

/** Whether a calendar would tell of something at this time. Canvas sends the year ahead, and a file can hold only some days. */
function covers({ calendar, isCanvas }: Comparison, ms: number) {
  if (!calendar.isWhole) return false;
  if (isCanvas) return calendar.entries.size < MOST_CANVAS_ENTRIES;
  return calendar.span.startMs <= ms && ms <= calendar.span.endMs;
}

/** Whether a calendar would tell of an event a week after this start. The rule of a series tells all its dates. */
function tellsOfWeekAfter(comparison: Comparison, id: string, startMs: number) {
  const { calendar, week: { timeZone } } = comparison;
  const start = toZonedIso(startMs, timeZone);
  return entryOf(id, calendar) === "series"
    || covers(comparison, Date.parse(zonedIso(addDays(start.slice(0, 10), 7), start.slice(11, 16), timeZone)));
}

function eventsOf(items: readonly ImportedItem[]) {
  return items.filter((item) => item.kind === "event");
}

/** The weekday and the times of an event on the student's clocks, which a class has in each week. */
function placeInWeek(moments: string, timeZone: string) {
  const [start, end] = moments.split("/").map((ms) => toZonedIso(Number(ms), timeZone));
  return `${weekdayIndex(start.slice(0, 10))} ${start.slice(11, 16)} ${end.slice(11, 16)}`;
}

/** Tells whether the week after has a class or work shift of this one again, beside the date that has `moved` from its time. */
export type ComesAgain = (item: WeekItem, moved?: ImportedItem) => boolean;

/**
 * Finds out whether a class or work shift that leaves this week is there again in the one
 * after: its calendar has it later on the same weekday at the same time, or does not tell
 * of those days. The student can have renamed theirs. Then its entry, or the other dates
 * of it in this week, tell what the calendar calls it.
 */
export function comesAgainIn(comparison: Comparison): ComesAgain {
  const { calendar, matches, week: { dates, timeZone } } = comparison;
  const sortedEvents = () =>
    groupBy(eventsOf(calendar.items), (event) => placeInWeek(momentsOf(timeOf(event)), timeZone));
  // Most calendars miss nothing, and a large one takes a moment to sort.
  let events: ReturnType<typeof sortedEvents> | undefined;
  const known = groupBy(calendar.items.filter(({ id }) => matches.has(id)), ({ id }) => matches.get(id)?.title);
  const titles = new Map(calendar.items.map(({ id, title }) => [id, title]));
  return (item, moved) => {
    const [imported] = importedOf(calendar, [item]);
    if (!imported || !("startAt" in item) || !repeatsWeekly(item) || !dates.includes(localDate(item.startAt, timeZone))) {
      return false;
    }
    const { endMs, externalId, startMs } = imported;
    if (!tellsOfWeekAfter(comparison, externalId, startMs)) return true;
    events ??= sortedEvents();
    const names = [item.title, titles.get(externalId), ...(known.get(item.title) ?? []).map(({ title }) => title)];
    return (events.get(placeInWeek(`${startMs}/${endMs}`, timeZone)) ?? []).some((later) => later !== moved
      && Date.parse(later.startAt) > startMs
      && (names.includes(later.title) || externalId.startsWith(`${later.seriesId}/`)));
  };
}

/** Finds the entries that are over in a calendar that tells of the week after and has no other of their name ahead. */
export function lastDatesIn(comparison: Comparison, now: number) {
  const ahead = new Set(eventsOf(comparison.calendar.items)
    .filter(({ startAt }) => Date.parse(startAt) > now)
    .map(({ title }) => title));
  return ({ id, startAt, title }: Pick<FixedEvent, "id" | "startAt" | "title">) =>
    !ahead.has(title) && tellsOfWeekAfter(comparison, id, Date.parse(startAt));
}

/** Whether two deadlines can be one. Canvas puts the name of a section behind the title when its date differs. */
function haveOneName(title: string, other: string) {
  const isWithSection = (plain: string, long: string) => {
    const [, name, course = ""] = /^(.*?)( \[[^\]]*\])?$/.exec(plain) ?? [];
    return long.startsWith(`${name} (`) && long.endsWith(`)${course}`);
  };
  return title === other || isWithSection(title, other) || isWithSection(other, title);
}

/**
 * What the week has from this calendar and the calendar has no longer, and what it has at
 * another time: of `changed` and of the deadlines that are there as a new entry. Only what
 * is ahead of the student in the week on screen matters, but a class that is over for good
 * also leaves with its other dates, or the week after would have it again.
 */
export function missingFrom(
  comparison: Comparison,
  { changed, comesAgain, hasTime, now }: {
    changed: readonly Change[];
    comesAgain: ComesAgain;
    hasTime: (deadlineAt: string) => boolean;
    now: number;
  },
): { changes: Change[]; gone: Gone[] } {
  const { calendar, current, matches, newItems, week: { dates, timeZone } } = comparison;
  const { isInDoubt, isSame } = compareNames(comparison);
  const held = new Set(matches.values());
  const cancelled = new Set<WeekItem>(current.cancelled);
  const readFrom = Date.parse(zonedIso(dates[0], "00:00", timeZone));

  const newTimes = new Set(eventsOf(newItems).map((event) => momentsOf(timeOf(event))));
  const namedTimes = new Set(eventsOf(calendar.items).flatMap((event) =>
    [event.id, event.title].map((name) => `${momentsOf(timeOf(event))} ${name}`)));

  const isMissing = ({ calendarId, externalId, item, startMs }: Imported) => {
    if (held.has(item) || startMs < readFrom) return false;
    // Some calendars give each date of a class an id of its own, and the student can have renamed or moved theirs.
    const then = momentsOf(item.source.externalTime ?? "");
    if (newTimes.has(then) || [externalId, item.title].some((name) => namedTimes.has(`${then} ${name}`))) return false;
    switch (entryOf(externalId, calendar)) {
      // Its rule tells all its dates, whatever else the calendar holds.
      case "series": return true;
      case "single": return covers(comparison, startMs);
      case "unreadable": return false;
      case undefined: return isSame && calendarId === calendar.id && covers(comparison, startMs);
    }
  };
  const isInWeek = (item: WeekItem) => "startAt" in item && dates.includes(localDate(item.startAt, timeZone));
  const isAhead = (item: WeekItem) => "startAt" in item
    ? Date.parse(item.startAt) > now && !cancelled.has(item)
    : item.deadlineAt !== undefined && hasTime(item.deadlineAt);
  const isOverForGood = (item: WeekItem) => "startAt" in item && repeatsWeekly(item) && !comesAgain(item);

  const missing = allImported(calendar, current)
    .filter((one) => (!("startAt" in one.item) || isInWeek(one.item)) && isMissing(one))
    .filter(({ item }) => isAhead(item) || isOverForGood(item));

  const work = missing.map(({ item }) => item).filter((item) => !("startAt" in item));
  const deadlines = calendar.items.filter(({ kind }) => kind !== "event");
  const newDeadlines = newItems.flatMap((item) => item.kind !== "event" && hasTime(item.deadlineAt) ? [item] : []);
  const moved = work.flatMap((item) => {
    const isNamesake = ({ title }: { title: string }) => title === item.title;
    const isOnlyOne = deadlines.filter(isNamesake).length === 1 && work.filter(isNamesake).length === 1;
    return isOnlyOne ? newDeadlines.filter(isNamesake).map((entry) => ({ current: item, item: entry })) : [];
  });

  const doubtOf = ({ externalId, item }: Imported): Gone["doubt"] => {
    if (!("startAt" in item) && newDeadlines.some(({ deadlineAt, title }) =>
      haveOneName(item.title, title) || Date.parse(deadlineAt) === Date.parse(item.source.externalTime ?? ""))) {
      return "new-deadline";
    }
    return isInDoubt && entryOf(externalId, calendar) === undefined ? "other-calendar" : null;
  };
  const gone = missing.filter(({ item }) => !moved.some((change) => change.current === item))
    .map((one): Gone => ({ because: one.item, comesAgain: comesAgain(one.item), doubt: doubtOf(one), item: one.item }));

  /** Whether a date has moved to a later week, onto a time at which its class takes place there anyway. */
  const isPutOff = ({ current: before, item }: Change) => {
    if (item.kind !== "event" || localDate(item.startAt, timeZone) <= dates[6]) return false;
    const place = placeInWeek(momentsOf(timeOf(item)), timeZone);
    return eventsWithCancelled(current).some((event) => repeatsWeekly(event) && isInWeek(event)
      && [before.title, item.title].includes(event.title)
      && timesOf(event).some((time) => time.includes("/") && placeInWeek(time, timeZone) === place)
      && (event !== before || comesAgain(before, item)));
  };
  const putOff = changed.filter(isPutOff);
  const leaving = putOff.filter((change) => !cancelled.has(change.current))
    .map(({ current: item }): Gone => ({ because: item, comesAgain: comesAgain(item), doubt: null, item }));

  const isLast = lastDatesIn(comparison, now);
  const others = eventsOf(calendar.items).flatMap((entry): Gone[] => {
    const item = matches.get(entry.id);
    if (!item || !("startAt" in item) || !isInWeek(item) || !isAtItsTime(item, entry)) return [];
    if (Date.parse(item.startAt) > now || !isLast(entry) || !isOverForGood(item)) return [];
    const reason = gone.find((other) => other.item.title === item.title && isOverForGood(other.item));
    return reason ? [{ ...reason, entry, item }] : [];
  });
  return { changes: [...changed.filter((change) => !putOff.includes(change)), ...moved], gone: [...gone, ...leaving, ...others] };
}
