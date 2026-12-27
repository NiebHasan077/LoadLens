import { entryOf, type Calendar, type ImportedItem } from "./calendar-file.ts";
import type { WeekItem, WeekItems } from "./calendar-import.ts";
import { repeatsWeekly } from "./new-week.ts";
import type { PlannerWeek } from "./planner-week.ts";
import { eventsWithCancelled } from "./week-events.ts";
import { toZonedIso, weekdayIndex, zonedIso } from "./zoned-time.ts";

// What the week has from a calendar that has it no longer. An entry can be
// missing for other reasons: this is another calendar, it ends before that time,
// or its text breaks off. So an item counts as gone only when the calendar shows
// that it was its own, and that it would still tell of it.

/** Canvas sends at most this many entries, so a calendar with as many can lack some. */
const MOST_CANVAS_ENTRIES = 1000;

/** A calendar beside the week that it is read for. */
export type Comparison = {
  calendar: Calendar;
  current: WeekItems;
  /** The ids of what the calendar holds of the week. */
  held: ReadonlySet<string>;
  isCanvas: boolean;
  /** What the calendar holds and the week does not. */
  newItems: readonly ImportedItem[];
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

/** Whether the week has something from a calendar of this name, and whether this calendar still holds any of it. */
function compareNames({ calendar, current, held }: Comparison) {
  const imported = importedOf([...eventsWithCancelled(current), ...current.drafts, ...current.tasks])
    .filter(({ calendarId }) => calendarId !== undefined && calendarId === calendar.id);
  return {
    isNew: imported.length === 0,
    isSame: imported.some(({ externalId, item }) => held.has(item.id) || entryOf(externalId, calendar) !== undefined),
  };
}

/**
 * What to remember a calendar by, with the items that the week takes from it. Two
 * calendars can have one name, as each one of Outlook is called "Calendar" at
 * first. The second gets nothing, so that neither is taken for the other.
 */
export function calendarIdFor(comparison: Comparison) {
  const { isNew, isSame } = compareNames(comparison);
  return isNew || isSame ? comparison.calendar.id : undefined;
}

/** Until when a calendar tells all that it has. */
function endOf({ calendar, isCanvas }: Comparison) {
  if (!calendar.isWhole) return -Infinity;
  if (isCanvas) return calendar.entries.size < MOST_CANVAS_ENTRIES ? Infinity : -Infinity;
  const last = calendar.items.at(-1);
  return last ? Date.parse(last.kind === "event" ? last.startAt : last.deadlineAt) : -Infinity;
}

/**
 * Whether a calendar has a class or work shift again, on the same weekday at the
 * same time. That is in a later week, since of this one the calendar has it no longer.
 */
function comesAgain({ endMs, externalId, item, startMs }: Imported, { items }: Calendar, timeZone: string) {
  if (!("startAt" in item) || !repeatsWeekly(item)) return false;
  const placeInWeek = (from: number, to: number) => {
    const [start, end] = [from, to].map((ms) => toZonedIso(ms, timeZone));
    return `${weekdayIndex(start.slice(0, 10))} ${start.slice(11, 16)} ${end.slice(11, 16)}`;
  };
  return items.some((later) => later.kind === "event"
    && (later.title === item.title || externalId.startsWith(`${later.seriesId}/`))
    && placeInWeek(Date.parse(later.startAt), Date.parse(later.endAt)) === placeInWeek(startMs, endMs));
}

/** What the week has from this calendar and the calendar has no longer. `isAhead` says what of the week still matters. */
export function goneFrom(comparison: Comparison, week: PlannerWeek, isAhead: (item: WeekItem) => boolean) {
  const { calendar, current, held, newItems } = comparison;
  const { isSame } = compareNames(comparison);
  const readFrom = Date.parse(zonedIso(week.dates[0], "00:00", week.timeZone));
  const end = endOf(comparison);
  const isGone = ({ calendarId, endMs, externalId, item, startMs }: Imported) => {
    if (held.has(item.id) || startMs < readFrom || !isAhead(item)) return false;
    // Some calendars give each date of a class an id of its own, and the student can have renamed theirs.
    const isThereAsNew = newItems.some((other) => other.kind === "event"
      && Date.parse(other.startAt) === startMs && Date.parse(other.endAt) === endMs);
    if (isThereAsNew) return false;
    switch (entryOf(externalId, calendar)) {
      // Its rule tells all its dates, whatever else the calendar holds.
      case "series": return true;
      case "single": return startMs < end;
      case "unreadable": return false;
      case undefined: return isSame && calendarId === calendar.id && startMs < end;
    }
  };
  return importedOf([...current.coreFixedEvents, ...current.drafts, ...current.tasks])
    .filter(isGone)
    .map((imported) => ({ comesAgain: comesAgain(imported, calendar, week.timeZone), item: imported.item }));
}
