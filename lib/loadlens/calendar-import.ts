import { readCalendar, type DaysToRead, type ImportedItem } from "./calendar-file.ts";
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

type WeekItem = FixedEvent | FlexibleTask | ImportedTaskDraft;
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

/** The days of a calendar to read: the week, and enough after it to find a deadline that moved. */
export function daysToRead(settings: PlanningSettings): DaysToRead {
  const { dates, timeZone } = weekOf(settings);
  return { from: dates[0], to: addDays(dates[6], 35), timeZone };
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

/**
 * What the student has decided about a calendar's items once they add these
 * offers: what they take, and what they leave out although it had a tick. The
 * next import offers those items without one, also when an item was added and
 * then deleted. A decision is kept until a week after its time, or until there
 * are MOST_DECISIONS newer ones.
 */
export function decidedAfter(decided: readonly string[], offers: readonly Offer[], now: number) {
  const items = offers.filter(({ isSuggested, isTaken }) => isSuggested || isTaken)
    .flatMap((offer): ImportedItem[] => offer.kind === "events" ? offer.events : [offer.item]);
  const endOf = (decision: string) => Date.parse(decision.split(" ")[0].split("/").at(-1) ?? "");
  return [...new Set([...decided, ...items.map(decisionOn)])]
    .filter((decision) => endOf(decision) > now - WEEK_MS)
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
 * What the calendar's items offer the week, with the ticks to start from, and
 * how many of them the planner holds already. An item is new when neither its
 * id nor its title and time are there, and a change when the calendar has moved
 * it since the import. What only the student has moved is known, and so is a
 * deadline whose task is in `otherWeek`, unless it now comes before that week.
 */
export function offersFrom(
  items: readonly ImportedItem[],
  current: WeekItems,
  settings: PlanningSettings,
  now: number,
  { decided = new Set(), otherWeek }: {
    decided?: ReadonlySet<string>;
    otherWeek?: ImportTarget["otherWeek"];
  } = {},
): { offers: Offer[]; known: number } {
  const { dates, timeZone } = weekOf(settings);
  const sunday = dates[6];
  const hasTime = (deadlineAt: string) =>
    Date.parse(deadlineAt) > Math.max(now, Date.parse(settings.horizonStartAt));
  /** The tick to start from. What the student has decided before gets none. */
  const startingTick = (item: ImportedItem, isWanted: boolean) => {
    const isDecided = decided.has(decisionOn(item));
    const isSuggested = isWanted && !isDecided;
    return { isDecided, isSuggested, isTaken: isSuggested };
  };
  const isInOtherWeek = (item: ImportedItem) => otherWeek !== undefined && item.kind !== "event"
    && Date.parse(item.deadlineAt) > Date.parse(otherWeek.settings.horizonStartAt)
    && matchOf(item, { coreFixedEvents: [], drafts: [], tasks: otherWeek.tasks }) !== undefined;
  let known = 0;
  const changes: Offer[] = [];
  const added: ImportedItem[] = [];
  for (const item of items) {
    const match = matchOf(item, current);
    if (!match && !isInOtherWeek(item)) {
      added.push(item);
    } else if (!match || [timeOf(match), match.source.externalTime ?? ""].some((time) => isSameTime(time, timeOf(item)))) {
      known += 1;
    } else if (item.kind === "event" || hasTime(item.deadlineAt)) {
      changes.push({ kind: "change", id: match.id, title: match.title, current: match, item, ...startingTick(item, true) });
    }
  }

  const events = added.filter((item) => item.kind === "event")
    .filter(({ startAt }) => dates.includes(localDate(startAt, timeZone)));
  const busy: Array<Pick<FixedEvent, "endAt" | "startAt" | "title">> =
    [...withOffers(current, changes, settings, now).coreFixedEvents];
  // The dates of one title are one offer, but for those that the student has decided about.
  const groups = groupBy(events, (event) => `${decided.has(decisionOn(event))} ${event.title}`);
  const eventOffers = [...groups.values()].map((group): Offer => {
    const overlapping = busy.filter((other) => group.some((event) => overlaps(
      Date.parse(event.startAt), Date.parse(event.endAt), Date.parse(other.startAt), Date.parse(other.endAt),
    )));
    const [{ id, title }] = group;
    const isFree = group.every((event) => event.isFree);
    const tick = startingTick(group[0], !isFree && overlapping.length === 0);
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
      ...startingTick(item, item.kind === "deadline" && localDate(item.deadlineAt, timeZone) <= sunday),
    }));
  return { offers: [...changes, ...eventOffers, ...deadlineOffers], known };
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
  const { known, offers } = offersFrom(calendar.items, current, settings, now, { decided, otherWeek });
  return { isCanvas, known, offers, unreadable: calendar.unreadable };
}

function sourceOf(item: ImportedItem): SourceReference {
  return { kind: "calendar", label: "Calendar", externalId: item.id, externalTime: timeOf(item) };
}

/**
 * The week's items with the offers that the student takes. Events enter it as
 * Fixed Events and deadlines as drafts, which wait for an estimate. A change
 * moves what is there and leaves the rest of it alone. A class that was cancelled
 * takes place once its calendar has moved it.
 */
export function withOffers(
  current: WeekItems,
  offers: readonly Offer[],
  { horizonStartAt }: Pick<PlanningSettings, "horizonStartAt">,
  now: number,
): WeekItems {
  const taken = offers.filter(({ isTaken }) => isTaken);
  const changes = new Map(taken.flatMap((offer) => offer.kind === "change" ? [[offer.id, offer.item]] : []));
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
    cancelled: cancelled.filter(({ id }) => !changes.has(id)),
    coreFixedEvents: [
      ...current.coreFixedEvents.map(changedEvent),
      ...cancelled.filter(({ id }) => changes.has(id)).map(changedEvent),
      ...events.map((event, index) => ({ id: ids[index], ...event })),
    ],
    drafts: [
      ...current.drafts.map(changedDraft),
      ...drafts.map((draft, index) => ({ id: ids[events.length + index], ...draft })),
    ],
    tasks: current.tasks.map(changedTask),
  };
}

/** Says how much the offers that the student takes have added to the planner, and how much they have moved in it. */
export function importMessage(offers: readonly Offer[]) {
  const added = { deadlines: 0, events: 0 };
  const moved = { deadlines: 0, events: 0 };
  for (const offer of offers.filter(({ isTaken }) => isTaken)) {
    if (offer.kind === "events") added.events += offer.events.length;
    else if (offer.kind !== "change") added.deadlines += 1;
    else if (offer.item.kind === "event") moved.events += 1;
    else moved.deadlines += 1;
  }
  const parts = [["added", amountOf(added)], ["moved", amountOf(moved)]].filter(([, amount]) => amount);
  return `LoadLens ${parts.map((part) => part.join(" ")).join(", and ")}.`;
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
  return offers.some((offer) => offer.isTaken && (offer.kind === "events"
    || (offer.kind === "change" && !("confirmationState" in offer.current))));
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
  if (!offers.some(({ isTaken }) => isTaken)) return "Tick what should enter your week.";
  return tooMuchIn(withOffers(current, offers, settings, now), current);
}
