import type { Calendar, ImportedItem } from "./calendar-file.ts";
import type { WeekItem, WeekItems } from "./calendar-import.ts";
import { groupBy } from "./group-by.ts";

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
export function timesOf(current: WeekItem) {
  return [timeOf(current), current.source.externalTime ?? ""].map(momentsOf);
}

/** Whether an item of the week is where the calendar has it. One that only the student has moved still counts as there. */
export function isAtItsTime(current: WeekItem, item: ImportedItem) {
  return timesOf(current).includes(momentsOf(timeOf(item)));
}

/** What an item of the week is known by in this calendar, if it came from one. */
export function idIn({ formerIds }: Pick<Calendar, "formerIds">, { source: { externalId } }: WeekItem) {
  return externalId && (formerIds.get(externalId) ?? externalId);
}

/** The class or shift that was cancelled, if this item of its calendar is that one again. */
export function calledOffAs(item: ImportedItem, { cancelled = [] }: Pick<WeekItems, "cancelled">) {
  return cancelled.find((event) => isAtItsTime(event, item)
    && (event.source.externalId === item.id || event.title === item.title));
}

/**
 * The item of the week that each one of `items` is, by its id in the calendar: one with
 * that id or with its title that is at its time, as when the student has typed it in, or
 * else the one that was imported from it, which has moved.
 *
 * For an event the time comes first, since the class that LoadLens copies into a new week
 * keeps the id that another date has in some calendars. Two deadlines with one title are
 * different work, so each of them stands for its own entry alone. What the calendar has
 * called off stands for none, so that it is new once it is there again.
 */
export function matchesIn(
  calendar: Calendar,
  items: readonly ImportedItem[],
  { cancelled = [], coreFixedEvents, drafts, tasks }: WeekItems,
): ReadonlyMap<string, WeekItem> {
  const candidates: WeekItem[] = [
    ...coreFixedEvents, ...cancelled.filter(({ source }) => !source.isCalledOff), ...drafts, ...tasks,
  ];
  const idOf = (current: WeekItem) => idIn(calendar, current);
  const atTimes = groupBy(
    candidates.flatMap((current) => timesOf(current).map((time) => ({ current, time }))),
    ({ time }) => time,
  );
  const byId = groupBy(candidates, idOf);
  const importedFrom = ({ id, kind }: ImportedItem) =>
    byId.get(id)?.filter((current) => "startAt" in current === (kind === "event")) ?? [];
  const ids = new Set<string | undefined>(calendar.items.map(({ id }) => id));

  const matches = new Map<string, WeekItem>();
  for (const item of items) {
    const there = (atTimes.get(momentsOf(timeOf(item))) ?? []).map(({ current }) => current);
    const namesakes = there.filter(({ title }) => title === item.title);
    const isElsewhere = item.kind !== "event" && importedFrom(item).some(({ title }) => title === item.title);
    const match = there.find((current) => idOf(current) === item.id)
      ?? (isElsewhere ? undefined : namesakes.find((current) => item.kind === "event" || !ids.has(idOf(current))));
    if (match) matches.set(item.id, match);
  }
  const held = new Set(matches.values());
  for (const item of items) {
    const moved = importedFrom(item).find((current) => !held.has(current));
    if (moved && !matches.has(item.id)) matches.set(item.id, moved);
  }
  return matches;
}
