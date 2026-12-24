import type { DaysToRead, ImportedItem } from "./calendar-file.ts";
import { placeOf } from "./event-form.ts";
import { newImportedIds } from "./new-ids.ts";
import type { WeeklyPlannerSnapshot } from "./persistence.ts";
import { weekOf } from "./planner-week.ts";
import { overlaps } from "./scheduling-helpers.ts";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  LocationKind,
  PlanningSettings,
  SourceReference,
} from "./types.ts";
import { addDays, localDate } from "./zoned-time.ts";

// What a calendar offers for the week on screen, and what becomes of the
// offers that the student takes. Reading a calendar changes no week by itself.

/**
 * The most events, tasks and drafts that an import may bring a week to. The
 * Coach, the AI plan and the saved week each have a limit of their own, and a
 * week of this size stays under all of them.
 */
const MOST_WEEK_ITEMS = 100;

/** What a week holds that a calendar can add to or change. */
export type WeekItems = Pick<WeeklyPlannerSnapshot, "coreFixedEvents" | "drafts" | "tasks">;

type WeekItem = FixedEvent | FlexibleTask | ImportedTaskDraft;
type ImportedEvent = Extract<ImportedItem, { kind: "event" }>;

/** A part of the calendar that the student takes into the week or leaves out. */
export type Offer = { id: string; title: string; isTaken: boolean } & (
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
  | { kind: "deadline" | "all-day"; item: Exclude<ImportedItem, ImportedEvent> }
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

/** The item of the week that a calendar's item is: the one imported from it, or one that the student typed in. */
function matchOf(item: ImportedItem, { coreFixedEvents, drafts, tasks }: WeekItems) {
  const candidates: WeekItem[] = item.kind === "event" ? coreFixedEvents : [...drafts, ...tasks];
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
 * it since the import. What only the student has moved is known.
 */
export function offersFrom(
  items: readonly ImportedItem[],
  current: WeekItems,
  settings: PlanningSettings,
  now: number,
): { offers: Offer[]; known: number } {
  const { dates, timeZone } = weekOf(settings);
  const sunday = dates[6];
  const hasTime = (deadlineAt: string) =>
    Date.parse(deadlineAt) > Math.max(now, Date.parse(settings.horizonStartAt));
  let known = 0;
  const changes: Offer[] = [];
  const added: ImportedItem[] = [];
  for (const item of items) {
    const match = matchOf(item, current);
    if (!match) {
      added.push(item);
    } else if ([timeOf(match), match.source.externalTime ?? ""].some((time) => isSameTime(time, timeOf(item)))) {
      known += 1;
    } else if (item.kind === "event" || hasTime(item.deadlineAt)) {
      changes.push({ kind: "change", id: match.id, title: match.title, current: match, item, isTaken: true });
    }
  }

  const events = added.filter((item) => item.kind === "event")
    .filter(({ startAt }) => dates.includes(localDate(startAt, timeZone)));
  const busy: Array<Pick<FixedEvent, "endAt" | "startAt" | "title">> =
    [...withOffers(current, changes, settings, now).coreFixedEvents];
  const eventOffers = [...Map.groupBy(events, ({ title }) => title)].map(([title, group]): Offer => {
    const overlapping = busy.filter((other) => group.some((event) => overlaps(
      Date.parse(event.startAt), Date.parse(event.endAt), Date.parse(other.startAt), Date.parse(other.endAt),
    )));
    const isFree = group.every((event) => event.isFree);
    const isTaken = !isFree && overlapping.length === 0;
    if (isTaken) busy.push(...group);
    return {
      kind: "events",
      id: group[0].id,
      title,
      events: group,
      category: categoryOf(title),
      location: null,
      isFree,
      overlaps: [...new Set(overlapping.map((other) => other.title))],
      isTaken,
    };
  });

  const deadlineOffers = added.filter((item) => item.kind !== "event")
    .filter(({ deadlineAt }) => hasTime(deadlineAt) && localDate(deadlineAt, timeZone) <= addDays(sunday, 7))
    .map((item): Offer => ({
      kind: item.kind,
      id: item.id,
      title: item.title,
      item,
      isTaken: item.kind === "deadline" && localDate(item.deadlineAt, timeZone) <= sunday,
    }));
  return { offers: [...changes, ...eventOffers, ...deadlineOffers], known };
}

function sourceOf(item: ImportedItem): SourceReference {
  return { kind: "calendar", label: "Calendar", externalId: item.id, externalTime: timeOf(item) };
}

/**
 * The week's items with the offers that the student takes. Events enter it as
 * Fixed Events and deadlines as drafts, which wait for an estimate. A change
 * moves what is there and leaves the rest of it alone.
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
  const takenIds = [...current.coreFixedEvents, ...current.drafts, ...current.tasks].map(({ id }) => id);
  const ids = newImportedIds(events.length + drafts.length, takenIds, now);
  return {
    coreFixedEvents: [
      ...current.coreFixedEvents.map(changedEvent),
      ...events.map((event, index) => ({ id: ids[index], ...event })),
    ],
    drafts: [
      ...current.drafts.map(changedDraft),
      ...drafts.map((draft, index) => ({ id: ids[events.length + index], ...draft })),
    ],
    tasks: current.tasks.map(changedTask),
  };
}

/** Whether the offers change what a plan is made from. A draft is in no plan before it has an estimate. */
export function changePlan(offers: readonly Offer[]) {
  return offers.some((offer) => offer.isTaken && (offer.kind === "events"
    || (offer.kind === "change" && !("confirmationState" in offer.current))));
}

function sizeOf({ coreFixedEvents, drafts, tasks }: WeekItems) {
  return coreFixedEvents.length + drafts.length + tasks.length;
}

/** Why the offers cannot enter the week as they are ticked, or null when they can. */
export function problemWith(
  current: WeekItems,
  offers: readonly Offer[],
  settings: PlanningSettings,
  now: number,
) {
  if (!offers.some(({ isTaken }) => isTaken)) return "Tick what should enter your week.";
  const size = sizeOf(withOffers(current, offers, settings, now));
  if (size <= MOST_WEEK_ITEMS || size === sizeOf(current)) return null;
  return `That makes ${size} events and deadlines, and a week holds at most ${MOST_WEEK_ITEMS}. Untick some.`;
}
