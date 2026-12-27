import { readCalendar, type Calendar, type DaysToRead, type ImportedItem } from "./calendar-file.ts";
import { calendarIdFor, goneFrom } from "./calendar-gone.ts";
import { placeOf } from "./event-form.ts";
import { groupBy } from "./group-by.ts";
import { newImportedIds } from "./new-ids.ts";
import type { PlannedWeek, WeeklyPlannerSnapshot } from "./persistence.ts";
import { weekOf } from "./planner-week.ts";
import { doubleFinder } from "./same-work.ts";
import { overlaps } from "./scheduling-helpers.ts";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  LocationKind,
  PlanningSettings,
  SourceReference,
} from "./types.ts";
import { eventsWithCancelled } from "./week-events.ts";
import { addDays, localDate } from "./zoned-time.ts";

// What a calendar offers for the week on screen, and what becomes of the
// offers that the student takes. Reading a calendar changes no week by itself.

/**
 * The most events and tasks that an import may bring a week to. The Coach, the
 * AI plan and the saved week each have a limit of their own, and a week of this
 * size stays under all of them.
 */
export const MOST_WEEK_ITEMS = 100;
/** The most drafts that an import may bring the planner to. A syllabus holds those of a whole term. */
export const MOST_DRAFTS = 100;
/** The most decisions about calendar items that a saved week holds, so that it always has room for its items. */
export const MOST_DECISIONS = 500;
const WEEK_MS = 7 * 24 * 60 * 60_000;

/** What a week holds that a calendar can add to or change. */
export type WeekItems = Pick<WeeklyPlannerSnapshot, "cancelled" | "coreFixedEvents" | "drafts" | "tasks">;

/** The ids that nothing new in this week can have. */
export function idsIn(week: WeekItems) {
  return [...eventsWithCancelled(week), ...week.drafts, ...week.tasks].map(({ id }) => id);
}

/** The week on screen, as an import needs to know it. */
export type ImportTarget = {
  current: WeekItems;
  /** What the student has decided about items of their Canvas calendar, as `decidedAfter` returns it. */
  decisions: readonly string[];
  /** The week that is planned beside the one on screen, whose deadlines are known too. */
  otherWeek?: Pick<PlannedWeek, "settings" | "tasks">;
  settings: PlanningSettings;
};

export type WeekItem = FixedEvent | FlexibleTask | ImportedTaskDraft;
type ImportedEvent = Extract<ImportedItem, { kind: "event" }>;

/** A part of the calendar that the student takes into the week or leaves out. */
export type Offer = {
  id: string;
  title: string;
  isTaken: boolean;
  /** Whether it had its tick from the start. */
  isSuggested: boolean;
  /** Whether the student has added it or left it out before, at this same time. */
  isDecided: boolean;
} & (
  /** Something in the week whose time the calendar has changed since the import. */
  | { kind: "change"; current: WeekItem; item: ImportedItem }
  /** What the week has and its calendar has no longer: events of one title, or one deadline. */
  | {
    kind: "gone";
    items: WeekItem[];
    /** Whether the calendar has these classes or shifts again later, so that they are only cancelled this week. */
    comesAgain: boolean;
  }
  /** The events of one title. The place follows the kind until the student chooses one. */
  | {
    kind: "events";
    events: ImportedEvent[];
    category: FixedEvent["category"];
    location: LocationKind | null;
    /** Whether the calendar shows their time as free. */
    isFree: boolean;
    /** The titles of what takes place at the same time. */
    overlaps: string[];
  }
  | {
    kind: "deadline" | "all-day";
    item: Exclude<ImportedItem, ImportedEvent>;
    /** The title of work from elsewhere that may be the same. */
    double: string | null;
  }
);

/**
 * The days of a calendar to read: the week, and a year after it to find what has
 * moved. Of a class, five more weeks are enough to see whether it goes on.
 */
export function daysToRead(settings: PlanningSettings): DaysToRead {
  const { dates, timeZone } = weekOf(settings);
  return { from: dates[0], seriesTo: addDays(dates[6], 35), to: addDays(dates[6], 366), timeZone };
}

/** When an item takes place, as an ISO 8601 interval, or when it is due. */
function timeOf(item: ImportedItem | WeekItem) {
  return "startAt" in item ? `${item.startAt}/${item.endAt}` : item.deadlineAt ?? "";
}

function isSameTime(left: string, right: string) {
  const instants = (time: string) => time.split("/").map((part) => Date.parse(part)).join("/");
  return instants(left) === instants(right);
}

/** Names an item at its time, so that a decision about it ends when the calendar moves it. */
function decisionOn(item: ImportedItem) {
  return `${timeOf(item)} ${item.id}`;
}

/** The decision on what the week has from a calendar, from when the student took it. */
function decisionToTake({ source }: WeekItem) {
  return `${source.externalTime} ${source.externalId}`;
}

/** The decision to keep something that its calendar has no longer. */
function decisionToKeep({ source }: WeekItem) {
  return `${source.externalTime} kept ${source.externalId}`;
}

/**
 * What the student has decided about a calendar's items once they add these
 * offers: what they take, and what they leave out although it had a tick. The
 * next import offers those items without one, also when an item was added and
 * then deleted. What left the week because its calendar had it no longer is new
 * once it is there again. A decision is kept until a week after its time, or
 * until there are MOST_DECISIONS newer ones.
 */
export function decidedAfter(decided: readonly string[], offers: readonly Offer[], now: number) {
  const left = offers.flatMap((offer) => offer.kind === "gone" && offer.isTaken ? offer.items : []);
  const made = offers.filter(({ isSuggested, isTaken }) => isSuggested || isTaken).flatMap((offer) => {
    switch (offer.kind) {
      case "gone": return offer.isTaken ? [] : offer.items.map(decisionToKeep);
      case "events": return offer.events.map(decisionOn);
      default: return [decisionOn(offer.item)];
    }
  });
  const isOver = new Set(left.map(decisionToTake));
  const endOf = (decision: string) => Date.parse(decision.split(" ")[0].split("/").at(-1) ?? "");
  return [...new Set([...decided, ...made])]
    .filter((decision) => !isOver.has(decision) && endOf(decision) > now - WEEK_MS)
    .slice(-MOST_DECISIONS);
}

/** The item of the week that a calendar's item is: the one imported from it, or one that the student typed in. */
function matchOf(item: ImportedItem, week: WeekItems) {
  const candidates: WeekItem[] = item.kind === "event" ? eventsWithCancelled(week) : [...week.drafts, ...week.tasks];
  return candidates.find(({ source }) => source.externalId === item.id)
    ?? candidates.find((current) => current.title === item.title && isSameTime(timeOf(current), timeOf(item)));
}

const TITLE_WORDS: Array<[RegExp, FixedEvent["category"]]> = [
  [/\b(exam|midterm|finals?|quiz|test)\b/i, "exam"],
  [/^work\b|\bshift\b/i, "work"],
  [/\b(flight|train|bus)\b/i, "travel"],
  [/\b(meeting|office hours|advising)\b/i, "meeting"],
  [/\b(class|lecture|lab|seminar|recitation|tutorial|discussion)\b/i, "class"],
  // A course code, such as CHEM 101 or CS-61A.
  [/\b[A-Z]{2,5}[- ]?\d{2,4}[A-Z]?\b/, "class"],
];

/** The kind of event that a title suggests. The student checks it before the event enters the week. */
export function categoryOf(title: string): FixedEvent["category"] {
  return TITLE_WORDS.find(([words]) => words.test(title))?.[1] ?? "personal";
}

/**
 * What a calendar offers the week, with the ticks to start from, and how many of
 * its items the planner holds already. An item is new when neither its id nor its
 * title and time are there, and a change when the calendar has moved it since the
 * import. What only the student has moved is known, and so is a deadline whose task
 * is in `otherWeek`, unless it now comes before that week. What the calendar has no
 * longer is offered to leave the week too.
 */
export function offersFrom(
  calendar: Calendar,
  current: WeekItems,
  settings: PlanningSettings,
  now: number,
  { decided = new Set(), isCanvas = false, otherWeek }: {
    decided?: ReadonlySet<string>;
    isCanvas?: boolean;
    otherWeek?: ImportTarget["otherWeek"];
  } = {},
): { offers: Offer[]; known: number } {
  const week = weekOf(settings);
  const { dates, timeZone } = week;
  const sunday = dates[6];
  const hasTime = (deadlineAt: string) =>
    Date.parse(deadlineAt) > Math.max(now, Date.parse(settings.horizonStartAt));
  /** The tick to start from. What the student has decided before gets none. */
  const startingTick = (decision: string, isWanted: boolean) => {
    const isDecided = decided.has(decision);
    const isSuggested = isWanted && !isDecided;
    return { isDecided, isSuggested, isTaken: isSuggested };
  };
  const isInOtherWeek = (item: ImportedItem) => otherWeek !== undefined && item.kind !== "event"
    && Date.parse(item.deadlineAt) > Date.parse(otherWeek.settings.horizonStartAt)
    && matchOf(item, { coreFixedEvents: [], drafts: [], tasks: otherWeek.tasks }) !== undefined;
  let known = 0;
  const changes: Offer[] = [];
  const held = new Set<string>();
  const newItems: ImportedItem[] = [];
  for (const item of calendar.items) {
    const match = matchOf(item, current);
    if (match) held.add(match.id);
    if (!match && !isInOtherWeek(item)) {
      newItems.push(item);
    } else if (!match || [timeOf(match), match.source.externalTime ?? ""].some((time) => isSameTime(time, timeOf(item)))) {
      known += 1;
    } else if (item.kind === "event" || hasTime(item.deadlineAt)) {
      changes.push({ kind: "change", id: match.id, title: match.title, current: match, item, ...startingTick(decisionOn(item), true) });
    }
  }

  const comparison = { calendar, current, held, isCanvas, newItems };
  const isAhead = (item: WeekItem) => "startAt" in item
    ? Date.parse(item.startAt) > now && dates.includes(localDate(item.startAt, timeZone))
    : item.deadlineAt !== undefined && hasTime(item.deadlineAt);
  const goneGroups = groupBy(goneFrom(comparison, week, isAhead), ({ comesAgain, item }) =>
    "startAt" in item ? `${decided.has(decisionToKeep(item))} ${comesAgain} ${item.title}` : item.id);
  const goneOffers = [...goneGroups.values()].map((group): Offer => {
    const [{ comesAgain, item }] = group;
    return {
      kind: "gone",
      id: item.id,
      title: item.title,
      items: group.map((gone) => gone.item),
      comesAgain,
      ...startingTick(decisionToKeep(item), true),
    };
  });

  const calendarId = calendarIdFor(comparison);
  const added = newItems.map((item) => ({ ...item, ...(calendarId && { calendarId }) }));
  const events = added.filter((item) => item.kind === "event")
    .filter(({ startAt }) => dates.includes(localDate(startAt, timeZone)));
  const busy: Array<Pick<FixedEvent, "endAt" | "startAt" | "title">> =
    [...withOffers(current, [...changes, ...goneOffers], settings, now).coreFixedEvents];
  // The dates of one title are one offer, but for those that the student has decided about.
  const groups = groupBy(events, (event) => `${decided.has(decisionOn(event))} ${event.title}`);
  const eventOffers = [...groups.values()].map((group): Offer => {
    const overlapping = busy.filter((other) => group.some((event) => overlaps(
      Date.parse(event.startAt), Date.parse(event.endAt), Date.parse(other.startAt), Date.parse(other.endAt),
    )));
    const [{ id, title }] = group;
    const isFree = group.every((event) => event.isFree);
    const tick = startingTick(decisionOn(group[0]), !isFree && overlapping.length === 0);
    if (tick.isTaken) busy.push(...group);
    return {
      kind: "events",
      id,
      title,
      events: group,
      category: categoryOf(title),
      location: null,
      isFree,
      overlaps: [...new Set(overlapping.map((other) => other.title))],
      ...tick,
    };
  });

  // Two entries of one calendar are never the same work.
  const doubleOf = doubleFinder(
    [...current.drafts, ...current.tasks, ...otherWeek?.tasks ?? []].filter(({ source }) => source.kind !== "calendar"),
    timeZone,
  );
  const deadlineOffers = added.filter((item) => item.kind !== "event")
    .filter(({ deadlineAt }) => hasTime(deadlineAt) && localDate(deadlineAt, timeZone) <= addDays(sunday, 7))
    .map((item): Offer => ({
      kind: item.kind,
      id: item.id,
      title: item.title,
      item,
      double: doubleOf(item),
      ...startingTick(decisionOn(item), item.kind === "deadline" && localDate(item.deadlineAt, timeZone) <= sunday),
    }));
  return { offers: [...changes, ...goneOffers, ...eventOffers, ...deadlineOffers], known };
}

/** What a calendar holds for the week on screen. */
export type Found = { isCanvas: boolean; known: number; offers: Offer[]; unreadable: number };

/**
 * Reads what a calendar offers the week on screen, or returns null when the text
 * is no calendar. The student's decisions are about their Canvas calendar, so
 * a file is offered whole each time.
 */
export function offersIn(
  text: string,
  isCanvas: boolean,
  { current, decisions, otherWeek, settings }: ImportTarget,
  now: number,
): Found | null {
  const calendar = readCalendar(text, daysToRead(settings));
  if (!calendar) return null;
  const decided = new Set(isCanvas ? decisions : []);
  const { known, offers } = offersFrom(calendar, current, settings, now, { decided, isCanvas, otherWeek });
  return { isCanvas, known, offers, unreadable: calendar.unreadable };
}

function sourceOf(item: ImportedItem): SourceReference {
  const { calendarId, id } = item;
  return { kind: "calendar", label: "Calendar", externalId: id, externalTime: timeOf(item), ...(calendarId && { calendarId }) };
}

/**
 * The week's items with the offers that the student takes. Events enter it as
 * Fixed Events and deadlines as drafts, which wait for an estimate. A change
 * moves what is there and leaves the rest of it alone. A class that was cancelled
 * takes place once its calendar has moved it. What the calendar has no longer
 * leaves the week, a class for this once if the calendar has it again later.
 */
export function withOffers(
  current: WeekItems,
  offers: readonly Offer[],
  { horizonStartAt }: Pick<PlanningSettings, "horizonStartAt">,
  now: number,
): WeekItems {
  const taken = offers.filter(({ isTaken }) => isTaken);
  const changes = new Map(taken.flatMap((offer) => offer.kind === "change" ? [[offer.id, offer.item]] : []));
  const comesBack = new Map(taken.flatMap((offer) =>
    offer.kind === "gone" ? offer.items.map(({ id }) => [id, offer.comesAgain]) : []));
  const stays = ({ id }: WeekItem) => !comesBack.has(id);
  const changedSource = (item: WeekItem, change: ImportedItem) => ({ ...item.source, externalTime: timeOf(change) });
  const changedEvent = (event: FixedEvent): FixedEvent => {
    const change = changes.get(event.id);
    return change?.kind === "event"
      ? { ...event, startAt: change.startAt, endAt: change.endAt, source: changedSource(event, change) }
      : event;
  };
  const changedDraft = (draft: ImportedTaskDraft): ImportedTaskDraft => {
    const change = changes.get(draft.id);
    return change && change.kind !== "event"
      ? { ...draft, deadlineAt: change.deadlineAt, source: changedSource(draft, change) }
      : draft;
  };
  const changedTask = (task: FlexibleTask): FlexibleTask => {
    const change = changes.get(task.id);
    if (!change || change.kind === "event") return task;
    const { deadlineAt } = change;
    const earliestStartAt = Date.parse(task.earliestStartAt) < Date.parse(deadlineAt)
      ? task.earliestStartAt
      : horizonStartAt;
    return { ...task, deadlineAt, earliestStartAt, source: changedSource(task, change) };
  };

  const events = taken.flatMap((offer) => offer.kind !== "events" ? [] : offer.events.map((event) => ({
    title: event.title,
    startAt: event.startAt,
    endAt: event.endAt,
    category: offer.category,
    location: placeOf(offer),
    source: sourceOf(event),
  })));
  const drafts = taken.flatMap((offer) => offer.kind !== "deadline" && offer.kind !== "all-day" ? [] : [{
    title: offer.title,
    deadlineAt: offer.item.deadlineAt,
    confirmationState: "estimate-needed" as const,
    source: sourceOf(offer.item),
  }]);
  const { cancelled = [] } = current;
  const ids = newImportedIds(events.length + drafts.length, idsIn(current), now);
  return {
    cancelled: [
      ...cancelled.filter(({ id }) => !changes.has(id)),
      ...current.coreFixedEvents.filter(({ id }) => comesBack.get(id)),
    ],
    coreFixedEvents: [
      ...current.coreFixedEvents.filter(stays).map(changedEvent),
      ...cancelled.filter(({ id }) => changes.has(id)).map(changedEvent),
      ...events.map((event, index) => ({ id: ids[index], ...event })),
    ],
    drafts: [
      ...current.drafts.filter(stays).map(changedDraft),
      ...drafts.map((draft, index) => ({ id: ids[events.length + index], ...draft })),
    ],
    tasks: current.tasks.filter(stays).map(changedTask),
  };
}

/** Says how much the offers that the student takes have added to the planner, moved in it and removed from it. */
export function importMessage(offers: readonly Offer[]) {
  const added = { deadlines: 0, events: 0 };
  const moved = { deadlines: 0, events: 0 };
  const removed = { deadlines: 0, events: 0 };
  for (const offer of offers.filter(({ isTaken }) => isTaken)) {
    if (offer.kind === "events") added.events += offer.events.length;
    else if (offer.kind === "change") moved[offer.item.kind === "event" ? "events" : "deadlines"] += 1;
    else if (offer.kind === "gone") removed["startAt" in offer.items[0] ? "events" : "deadlines"] += offer.items.length;
    else added.deadlines += 1;
  }
  const parts = [["added", amountOf(added)], ["moved", amountOf(moved)], ["removed", amountOf(removed)]]
    .filter(([, amount]) => amount)
    .map((part) => part.join(" "));
  return `LoadLens ${[parts.slice(0, -1).join(", "), parts.at(-1)].filter(Boolean).join(", and ")}.`;
}

/** How many events and deadlines, in words. Nothing for none. */
export function amountOf({ deadlines, events = 0 }: { deadlines: number; events?: number }) {
  const amounts = [[events, "event"], [deadlines, "deadline"]] as const;
  return new Intl.ListFormat("en-US").format(amounts
    .filter(([count]) => count > 0)
    .map(([count, noun]) => `${count} ${noun}${count === 1 ? "" : "s"}`));
}

/** Whether the offers change what a plan is made from. A draft is in no plan before it has an estimate. */
export function changePlan(offers: readonly Offer[]) {
  const isPlanned = (item: WeekItem) => !("confirmationState" in item);
  return offers.some((offer) => offer.isTaken && (offer.kind === "events"
    || (offer.kind === "change" && isPlanned(offer.current))
    || (offer.kind === "gone" && offer.items.some(isPlanned))));
}

/** Whether a calendar offers to change something that the week has, and not only to add to it. */
export function changeWeek(offers: readonly Offer[]) {
  return offers.some(({ kind }) => kind === "change" || kind === "gone");
}

/** Why the planner cannot hold what an import makes of it, or null when it can. What is there already is no reason. */
export function tooMuchIn(next: WeekItems, current: WeekItems) {
  const sizeOf = (week: WeekItems) => eventsWithCancelled(week).length + week.tasks.length;
  if (sizeOf(next) > Math.max(MOST_WEEK_ITEMS, sizeOf(current))) {
    return `That makes ${sizeOf(next)} events and tasks, and a week holds at most ${MOST_WEEK_ITEMS}. Untick some.`;
  }
  if (next.drafts.length > Math.max(MOST_DRAFTS, current.drafts.length)) {
    return `That makes ${next.drafts.length} deadlines without an estimate, and your planner holds at most ${MOST_DRAFTS}. Untick some.`;
  }
  return null;
}

/** Why the offers cannot enter the week as they are ticked, or null when they can. */
export function problemWith(
  current: WeekItems,
  offers: readonly Offer[],
  settings: PlanningSettings,
  now: number,
) {
  if (!offers.some(({ isTaken }) => isTaken)) {
    return changeWeek(offers) ? "Tick what should change in your week." : "Tick what should enter your week.";
  }
  return tooMuchIn(withOffers(current, offers, settings, now), current);
}
