import { decisionOn, decisionToKeep } from "./calendar-decisions.ts";
import { readCalendar, type Calendar, type DaysToRead, type ImportedItem } from "./calendar-file.ts";
import { calendarIdFor, comesAgainIn, lastDatesIn, missingFrom, type Gone } from "./calendar-gone.ts";
import { calledOffAs, isAtItsTime, matchesIn, timeOf } from "./calendar-match.ts";
import { placeOf } from "./event-form.ts";
import { groupBy } from "./group-by.ts";
import { newImportedIds } from "./new-ids.ts";
import { repeatsWeekly } from "./new-week.ts";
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

/** What a week holds that a calendar can add to or change. */
export type WeekItems = Pick<WeeklyPlannerSnapshot, "cancelled" | "coreFixedEvents" | "drafts" | "tasks">;

/** The ids that nothing new in this week can have. */
export function idsIn(week: WeekItems) {
  return [...eventsWithCancelled(week), ...week.drafts, ...week.tasks].map(({ id }) => id);
}

/** The week on screen, as an import needs to know it. */
export type ImportTarget = {
  current: WeekItems;
  /** What the student has decided about items of their Canvas calendar, from calendar-decisions.ts. */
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
  | {
    kind: "change";
    current: WeekItem;
    item: ImportedItem;
    /** Whether a class or shift leaves this week and the one after has it again at its time, so that this one is only cancelled. */
    comesAgain: boolean;
  }
  /** What the week has and its calendar has no longer: events of one title, or one deadline. */
  | {
    kind: "gone";
    items: WeekItem[];
    /** Whether the week after has these classes or shifts again, so that they are only cancelled this week. */
    comesAgain: boolean;
    /** Why they may not be gone after all, if there is a reason. */
    doubt: Gone["doubt"];
    /** What the calendar still has of them: dates that are over, of a class that has no more. */
    entries: ImportedItem[];
  }
  /** The events of one title. The place follows the kind until the student chooses one. */
  | {
    kind: "events";
    events: ImportedEvent[];
    category: FixedEvent["category"];
    location: LocationKind | null;
    /** Whether the calendar shows their time as free. */
    isFree: boolean;
    /** Whether these are the last dates of a class or shift, all of them over. LoadLens would have it again each week. */
    isOver: boolean;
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

function startMs(item: WeekItem) {
  return Date.parse(timeOf(item).split("/")[0]);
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
  const isInWeek = ({ startAt }: Pick<FixedEvent, "startAt">) => dates.includes(localDate(startAt, timeZone));
  const hasTime = (deadlineAt: string) =>
    Date.parse(deadlineAt) > Math.max(now, Date.parse(settings.horizonStartAt));
  /** The tick to start from. What the student has decided before gets none. */
  const startingTick = (decision: string, isWanted: boolean) => {
    const isDecided = decided.has(decision);
    const isSuggested = isWanted && !isDecided;
    return { isDecided, isSuggested, isTaken: isSuggested };
  };
  const matches = matchesIn(calendar, calendar.items, current);
  const inOtherWeek = matchesIn(
    calendar,
    calendar.items.filter((item) => otherWeek && item.kind !== "event"
      && Date.parse(item.deadlineAt) > Date.parse(otherWeek.settings.horizonStartAt)),
    { coreFixedEvents: [], drafts: [], tasks: otherWeek?.tasks ?? [] },
  );
  const unmatched = calendar.items.filter(({ id }) => !matches.has(id) && !inOtherWeek.has(id));
  const changed = calendar.items.flatMap((item) => {
    const match = matches.get(item.id);
    return match && !isAtItsTime(match, item) ? [{ current: match, item }] : [];
  });

  const comparison = { calendar, current, isCanvas, matches, newItems: unmatched, week };
  const comesAgain = comesAgainIn(comparison);
  const { changes, gone } = missingFrom(comparison, { changed, comesAgain, hasTime, now });
  const changeOffers = changes
    .filter(({ item }) => item.kind === "event" || hasTime(item.deadlineAt))
    .map(({ current: before, item }): Offer => ({
      kind: "change",
      id: before.id,
      title: before.title,
      current: before,
      item,
      comesAgain: item.kind === "event" && !isInWeek(item) && comesAgain(before, item),
      ...startingTick(decisionOn(item), true),
    }));
  const goneGroups = groupBy(gone, (one) => "startAt" in one.item
    ? `${decided.has(decisionToKeep(one.because))} ${one.comesAgain} ${one.doubt} ${one.item.title}`
    : one.item.id);
  const goneOffers = [...goneGroups.values()].map((group): Offer => {
    const [{ because, comesAgain: isOnlyCancelled, doubt, item }] = group;
    return {
      kind: "gone",
      id: item.id,
      title: item.title,
      items: group.map((one) => one.item).sort((left, right) => startMs(left) - startMs(right)),
      comesAgain: isOnlyCancelled,
      doubt,
      entries: group.flatMap(({ entry }) => entry ?? []),
      ...startingTick(decisionToKeep(because), doubt === null),
    };
  });

  const newItems = unmatched.filter((item) => !changes.some((change) => change.item === item));
  const calendarId = calendarIdFor(comparison);
  const added = newItems.map((item) => ({ ...item, ...(calendarId && { calendarId }) }));
  const events = added.filter((item) => item.kind === "event").filter(isInWeek);
  const busy: Array<Pick<FixedEvent, "endAt" | "startAt" | "title">> =
    [...withOffers(current, [...changeOffers, ...goneOffers], settings, now).coreFixedEvents];
  const isLast = lastDatesIn(comparison, now);
  // The dates of one title are one offer, but for those that the student has decided about.
  const groups = groupBy(events, (event) => `${decided.has(decisionOn(event))} ${event.title}`);
  const eventOffers = [...groups.values()].map((group): Offer => {
    const overlapping = busy.filter((other) => group.some((event) => overlaps(
      Date.parse(event.startAt), Date.parse(event.endAt), Date.parse(other.startAt), Date.parse(other.endAt),
    )));
    const [{ id, title }] = group;
    const before = group.map((event) => calledOffAs(event, current)).find((event) => event !== undefined);
    const category = before?.category ?? categoryOf(title);
    const isFree = group.every((event) => event.isFree);
    const isOver = repeatsWeekly({ category }) && group.every(isLast);
    const tick = startingTick(decisionOn(group[0]), !isFree && !isOver && overlapping.length === 0);
    if (tick.isTaken) busy.push(...group);
    return {
      kind: "events",
      id,
      title,
      events: group,
      category,
      location: before?.location ?? null,
      isFree,
      isOver,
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
  return {
    offers: [...changeOffers, ...goneOffers, ...eventOffers, ...deadlineOffers],
    known: calendar.items.length - unmatched.length - changed.length,
  };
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
  // A decision ends in the id of its item, which can have another one by now.
  const asNow = (decision: string) => decision.replace(/\S+$/, (id) => calendar.formerIds.get(id) ?? id);
  const decided = new Set(isCanvas ? decisions.map(asNow) : []);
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
 * takes place once its calendar has moved it, or has it again after calling it off.
 * What the calendar has no longer leaves the week, a class for this once if the week
 * after has it again. The same goes for one that moves to another week, and then its
 * new date is an event of its own, so that the class is at its usual time in the weeks
 * between.
 */
export function withOffers(
  current: WeekItems,
  offers: readonly Offer[],
  { horizonStartAt }: Pick<PlanningSettings, "horizonStartAt">,
  now: number,
): WeekItems {
  const taken = offers.filter(({ isTaken }) => isTaken);
  const changes = new Map(taken.flatMap((offer) => offer.kind === "change" ? [[offer.id, offer]] : []));
  const comesBack = new Map(taken.flatMap((offer) =>
    offer.kind === "gone" ? offer.items.map(({ id }) => [id, offer.comesAgain]) : []));
  const stays = ({ id }: WeekItem) => !comesBack.has(id);
  const isAway = ({ id }: WeekItem) => changes.get(id)?.comesAgain ?? false;
  const changedSource = (item: WeekItem, change: ImportedItem) =>
    ({ ...item.source, externalId: change.id, externalTime: timeOf(change) });
  const changedEvent = (event: FixedEvent): FixedEvent => {
    const change = changes.get(event.id)?.item;
    return change?.kind === "event"
      ? { ...event, startAt: change.startAt, endAt: change.endAt, source: changedSource(event, change) }
      : event;
  };
  const changedDraft = (draft: ImportedTaskDraft): ImportedTaskDraft => {
    const change = changes.get(draft.id)?.item;
    return change && change.kind !== "event"
      ? { ...draft, deadlineAt: change.deadlineAt, source: changedSource(draft, change) }
      : draft;
  };
  const changedTask = (task: FlexibleTask): FlexibleTask => {
    const change = changes.get(task.id)?.item;
    if (!change || change.kind === "event") return task;
    const { deadlineAt } = change;
    const earliestStartAt = Date.parse(task.earliestStartAt) < Date.parse(deadlineAt)
      ? task.earliestStartAt
      : horizonStartAt;
    return { ...task, deadlineAt, earliestStartAt, source: changedSource(task, change) };
  };

  // Each class that its calendar had called off comes back once, also when there are two entries for it now.
  let { cancelled = [] } = current;
  const onAgain = new Map<ImportedItem, FixedEvent>();
  const entries = taken.flatMap((offer) =>
    offer.kind === "events" ? offer.events : offer.kind === "change" ? [offer.item] : []);
  for (const entry of entries) {
    const before = calledOffAs(entry, { cancelled });
    if (!before) continue;
    onAgain.set(entry, before);
    cancelled = cancelled.filter((event) => event !== before);
  }

  const events = taken.flatMap((offer) => offer.kind !== "events" ? [] : offer.events.map((event) => ({
    id: onAgain.get(event)?.id,
    title: onAgain.get(event)?.title ?? event.title,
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
  const away = eventsWithCancelled(current).filter(isAway);
  const isCalledOff = (event: FixedEvent) => isAway(event) || comesBack.get(event.id);
  const ids = newImportedIds(events.length + drafts.length + away.length, idsIn(current), now);
  return {
    cancelled: [
      ...cancelled.filter((event) => stays(event) && (isAway(event) || !changes.has(event.id))),
      ...current.coreFixedEvents.filter(isCalledOff),
    ].map((event) => isCalledOff(event) ? { ...event, source: { ...event.source, isCalledOff: true } } : event),
    coreFixedEvents: [
      ...current.coreFixedEvents.filter((event) => stays(event) && !isAway(event)).map(changedEvent),
      ...cancelled.filter((event) => changes.has(event.id) && !isAway(event)).map(changedEvent),
      ...away.map((event, index) => ({ ...changedEvent(event), id: ids[events.length + drafts.length + index] })),
      ...events.map((event, index) => ({ ...event, id: event.id ?? ids[index] })),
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
