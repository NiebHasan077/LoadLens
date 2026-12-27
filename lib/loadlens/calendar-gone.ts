import { entryOf, seriesIn, type Calendar, type ImportedItem } from "./calendar-file.ts";
import type { WeekItem, WeekItems } from "./calendar-import.ts";
import { isAtItsTime, momentsOf, timeOf } from "./calendar-match.ts";
import { groupBy } from "./group-by.ts";
import { repeatsWeekly } from "./new-week.ts";
import type { PlannerWeek } from "./planner-week.ts";
import { eventsWithCancelled } from "./week-events.ts";
import { localDate, toZonedIso, weekdayIndex, zonedIso } from "./zoned-time.ts";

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
};

/** What the week has and its calendar has no longer. */
export type Gone = {
  item: WeekItem;
  /** Whether it is a class or work shift that the calendar has again in a later week. */
  comesAgain: boolean;
  /** Whether a new deadline of the calendar can be the same work. */
  isUnsure: boolean;
  /** The item whose missing makes this one leave, which is the item itself for most. */
  because: WeekItem;
  /** The entry of a date that is over, which the calendar still has of a class that it has no more ahead. */
  entry?: ImportedItem;
};

/** The items that came from a calendar, with the id and the time that they had in it. */
function importedOf(items: readonly WeekItem[]) {
  return items.flatMap((item) => {
    const { calendarId, externalId, externalTime, kind } = item.source;
    if (kind !== "calendar" || !externalId || !externalTime) return [];
    const [startMs, endMs = startMs] = externalTime.split("/").map((time) => Date.parse(time));
    return [{ calendarId, endMs, externalId, item, startMs }];
  });
}
type Imported = ReturnType<typeof importedOf>[number];

function allImported(week: WeekItems) {
  return importedOf([...eventsWithCancelled(week), ...week.drafts, ...week.tasks]);
}

/**
 * Whether the week has something from a calendar of this name, and whether this is that
 * calendar. Two of them can share an invitation, so a file must still hold half of what
 * the week has, where a series counts once. The Canvas calendar is the student's own.
 */
function compareNames({ calendar, current, isCanvas, matches }: Comparison) {
  const imported = allImported(current)
    .filter(({ calendarId }) => calendarId !== undefined && calendarId === calendar.id);
  const isEntry = ({ externalId }: Imported) => entryOf(externalId, calendar) !== undefined;
  const series = [...groupBy(imported, ({ externalId }) => seriesIn(externalId)).values()];
  const held = new Set(matches.values());
  return {
    isNew: imported.length === 0,
    isSame: isCanvas
      ? imported.some((one) => held.has(one.item) || isEntry(one))
      : series.length > 0 && series.filter((dates) => dates.some(isEntry)).length * 2 >= series.length,
  };
}

/**
 * What to remember a calendar by, with the items that the week takes from it. Two
 * calendars can have one name, as many are called "Home" or "Calendar" at first. The
 * second gets nothing, so that neither is taken for the other.
 */
export function calendarIdFor(comparison: Comparison) {
  const { isNew, isSame } = compareNames(comparison);
  return isNew || isSame ? comparison.calendar.id : undefined;
}

/** Whether a calendar would tell of something at this time. Canvas sends the year ahead, and a file can hold only some days. */
function covers({ calendar, isCanvas }: Comparison, ms: number) {
  if (!calendar.isWhole) return false;
  if (isCanvas) return calendar.entries.size < MOST_CANVAS_ENTRIES;
  return calendar.span.startMs <= ms && ms <= calendar.span.endMs;
}

/** Tells whether the calendar has a class or work shift again later, beside the date that has `moved` from its time. */
export type LaterDates = (item: WeekItem, moved?: ImportedItem) => boolean;

/**
 * Finds out whether a calendar has a class or work shift again in a later week, on the same
 * weekday at the same time. The student can have renamed theirs. Then the dates of it that
 * are still there tell what the calendar calls it.
 */
export function laterDatesIn({ calendar, matches }: Comparison, timeZone: string): LaterDates {
  const placeInWeek = (from: number, to: number) => {
    const [start, end] = [from, to].map((ms) => toZonedIso(ms, timeZone));
    return `${weekdayIndex(start.slice(0, 10))} ${start.slice(11, 16)} ${end.slice(11, 16)}`;
  };
  const sortedEvents = () => groupBy(
    calendar.items.filter((item) => item.kind === "event"),
    ({ endAt, startAt }) => placeInWeek(Date.parse(startAt), Date.parse(endAt)),
  );
  // Most calendars miss nothing, and a large one takes a moment to sort.
  let events: ReturnType<typeof sortedEvents> | undefined;
  const known = groupBy(calendar.items.filter(({ id }) => matches.has(id)), ({ id }) => matches.get(id)?.title);
  return (item, moved) => {
    const [imported] = importedOf([item]);
    if (!imported || !("startAt" in item) || !repeatsWeekly(item)) return false;
    const { endMs, externalId, startMs } = imported;
    events ??= sortedEvents();
    const names = [item, ...known.get(item.title) ?? []].map(({ title }) => title);
    return (events.get(placeInWeek(startMs, endMs)) ?? []).some((later) => later !== moved
      && Date.parse(later.startAt) > startMs
      && (names.includes(later.title) || externalId.startsWith(`${later.seriesId}/`)));
  };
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
 * What the week has from this calendar and the calendar has no longer, and the deadlines
 * that it has as a new entry with another date. Only what is ahead of the student in the
 * week on screen matters, but a class that is over for good also leaves with its other
 * dates, or the week after would have it again.
 */
export function missingFrom(
  comparison: Comparison,
  { hasLaterDate, hasTime, now, week }: {
    hasLaterDate: LaterDates;
    hasTime: (deadlineAt: string) => boolean;
    now: number;
    week: PlannerWeek;
  },
): { gone: Gone[]; moved: Array<{ current: WeekItem; item: ImportedItem }> } {
  const { calendar, current, matches, newItems } = comparison;
  const { isSame } = compareNames(comparison);
  const held = new Set(matches.values());
  const cancelled = new Set<WeekItem>(current.cancelled);
  const readFrom = Date.parse(zonedIso(week.dates[0], "00:00", week.timeZone));

  const eventsOf = (items: readonly ImportedItem[]) => items.filter(({ kind }) => kind === "event");
  const newTimes = new Set(eventsOf(newItems).map((event) => momentsOf(timeOf(event))));
  const namedTimes = new Set(eventsOf(calendar.items).map((event) => `${momentsOf(timeOf(event))} ${event.title}`));

  const isMissing = ({ calendarId, externalId, item, startMs }: Imported) => {
    if (held.has(item) || startMs < readFrom) return false;
    // Some calendars give each date of a class an id of its own, and the student can have renamed or moved theirs.
    const then = momentsOf(item.source.externalTime ?? "");
    if (newTimes.has(then) || namedTimes.has(`${then} ${item.title}`)) return false;
    switch (entryOf(externalId, calendar)) {
      // Its rule tells all its dates, whatever else the calendar holds.
      case "series": return true;
      case "single": return covers(comparison, startMs);
      case "unreadable": return false;
      case undefined: return isSame && calendarId === calendar.id && covers(comparison, startMs);
    }
  };
  const isInWeek = (item: WeekItem) => "startAt" in item && week.dates.includes(localDate(item.startAt, week.timeZone));
  const isAhead = (item: WeekItem) => "startAt" in item
    ? Date.parse(item.startAt) > now && !cancelled.has(item)
    : item.deadlineAt !== undefined && hasTime(item.deadlineAt);
  const isOverForGood = (item: WeekItem) => "startAt" in item && repeatsWeekly(item) && !hasLaterDate(item);

  const imported = allImported(current).filter(({ item }) => !("startAt" in item) || isInWeek(item));
  const missing = imported.filter(isMissing).map(({ item }) => item)
    .filter((item) => isAhead(item) || isOverForGood(item));

  const work = missing.filter((item) => !("startAt" in item));
  const deadlines = calendar.items.filter(({ kind }) => kind !== "event");
  const newDeadlines = newItems.flatMap((item) => item.kind !== "event" && hasTime(item.deadlineAt) ? [item] : []);
  const moved = work.flatMap((item) => {
    const isNamesake = ({ title }: { title: string }) => title === item.title;
    const isOnlyOne = deadlines.filter(isNamesake).length === 1 && work.filter(isNamesake).length === 1;
    return isOnlyOne ? newDeadlines.filter(isNamesake).map((entry) => ({ current: item, item: entry })) : [];
  });

  const isUnsure = (item: WeekItem) => !("startAt" in item) && newDeadlines.some(({ deadlineAt, title }) =>
    haveOneName(item.title, title) || Date.parse(deadlineAt) === Date.parse(item.source.externalTime ?? ""));
  const gone = missing.filter((item) => !moved.some((change) => change.current === item))
    .map((item): Gone => ({ because: item, comesAgain: hasLaterDate(item), isUnsure: isUnsure(item), item }));
  const others = calendar.items.flatMap((entry): Gone[] => {
    const item = matches.get(entry.id);
    if (!item || !("startAt" in item) || !isInWeek(item) || !isAtItsTime(item, entry) || Date.parse(item.startAt) > now) return [];
    const reason = missing.find((other) => other.title === item.title && isOverForGood(other));
    return reason && isOverForGood(item) ? [{ because: reason, comesAgain: false, entry, isUnsure: false, item }] : [];
  });
  return { gone: [...gone, ...others], moved };
}
