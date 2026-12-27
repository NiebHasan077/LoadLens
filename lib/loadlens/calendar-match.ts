import type { ImportedItem } from "./calendar-file.ts";
import type { WeekItem, WeekItems } from "./calendar-import.ts";
import { groupBy } from "./group-by.ts";
import { eventsWithCancelled } from "./week-events.ts";

// Which items of the week a calendar's items are.

/** When an item takes place, as an ISO 8601 interval, or when it is due. */
export function timeOf(item: ImportedItem | WeekItem) {
  return "startAt" in item ? `${item.startAt}/${item.endAt}` : item.deadlineAt ?? "";
}

/** A time in a form that is the same for each way to write it. Only an event has one with an end. */
export function momentsOf(time: string) {
  return time.split("/").map((part) => Date.parse(part)).join("/");
}

/** The times of an item of the week: its own, and the one that its calendar had when it was imported. */
function timesOf(current: WeekItem) {
  return [timeOf(current), current.source.externalTime ?? ""].map(momentsOf);
}

/** Whether an item of the week is where the calendar has it. One that only the student has moved still counts as there. */
export function isAtItsTime(current: WeekItem, item: ImportedItem) {
  return timesOf(current).includes(momentsOf(timeOf(item)));
}

/**
 * The item of the week that each one of a calendar is, by its id: one with that id or
 * with its title that is at its time, as when the student has typed it in, or else the
 * one that was imported from it, which has moved. The time comes first, since the class
 * that LoadLens copies into a new week keeps the id that another date has in some calendars.
 */
export function matchesIn(items: readonly ImportedItem[], week: WeekItems): ReadonlyMap<string, WeekItem> {
  const candidates: WeekItem[] = [...eventsWithCancelled(week), ...week.drafts, ...week.tasks];
  const atTimes = groupBy(
    candidates.flatMap((current) => timesOf(current).map((time) => ({ current, time }))),
    ({ time }) => time,
  );
  const matches = new Map<string, WeekItem>();
  for (const item of items) {
    const there = (atTimes.get(momentsOf(timeOf(item))) ?? []).map(({ current }) => current);
    const match = there.find(({ source }) => source.externalId === item.id) ?? there.find(({ title }) => title === item.title);
    if (match) matches.set(item.id, match);
  }
  const held = new Set(matches.values());
  const others = groupBy(candidates.filter((current) => !held.has(current)), ({ source }) => source.externalId);
  for (const item of items) {
    const moved = others.get(item.id)?.find((current) => "startAt" in current === (item.kind === "event"));
    if (moved && !matches.has(item.id)) matches.set(item.id, moved);
  }
  return matches;
}
