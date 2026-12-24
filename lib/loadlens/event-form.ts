import { newManualEventIds } from "./manual-ids.ts";
import type { PlannerWeek } from "./planner-week.ts";
import type { FixedEvent, LocationKind } from "./types.ts";
import { addDays, zonedIso } from "./zoned-time.ts";

/** What a student enters to add an event on one or more days of the week. */
export type EventDraft = {
  title: string;
  /** The chosen days, as local dates in the week. */
  dates: string[];
  /** Local times, "HH:MM", or empty while the student has not entered them. */
  startTime: string;
  endTime: string;
  category: FixedEvent["category"];
  /** The place the student chose, or null while it follows the kind of event. */
  location: LocationKind | null;
};

export const emptyEventDraft: EventDraft = {
  title: "",
  dates: [],
  startTime: "",
  endTime: "",
  category: "class",
  location: null,
};

const USUAL_PLACES: Record<FixedEvent["category"], LocationKind> = {
  class: "campus",
  exam: "campus",
  meeting: "campus",
  personal: "home",
  travel: "off-campus",
  work: "off-campus",
};

/**
 * Where the event takes place. An event on campus brings two commutes with
 * it, so a shift or a dentist's visit must not be on campus only because the
 * student passed over that field.
 */
export function placeOf({ category, location }: Pick<EventDraft, "category" | "location">) {
  return location ?? USUAL_PLACES[category];
}

function minuteOf(time: string) {
  const [hour, minute] = time.split(":").map(Number);
  return hour * 60 + minute;
}

/** Whether the event runs past midnight: its end is a time before its start. */
export function endsNextDay({ endTime, startTime }: Pick<EventDraft, "endTime" | "startTime">) {
  return minuteOf(endTime) < minuteOf(startTime);
}

/** How long the event lasts, or null while its times do not say. */
export function eventMinutes(draft: Pick<EventDraft, "endTime" | "startTime">) {
  if (!draft.startTime || !draft.endTime || draft.startTime === draft.endTime) return null;
  const minutes = minuteOf(draft.endTime) - minuteOf(draft.startTime);
  return endsNextDay(draft) ? minutes + 24 * 60 : minutes;
}

/** The events that the form describes, one for each chosen day, or what it still needs. */
export function eventsFromDraft(
  draft: EventDraft,
  { timeZone }: PlannerWeek,
  takenIds: readonly string[],
  now = Date.now(),
): { events: FixedEvent[] } | { problem: string } {
  const title = draft.title.trim();
  if (!title) return { problem: "Give the event a title." };
  if (draft.dates.length === 0) return { problem: "Choose at least one day." };
  if (!draft.startTime || !draft.endTime) return { problem: "Enter when the event starts and ends." };

  const ids = newManualEventIds(draft.dates.length, takenIds, now);
  const events = [...draft.dates].sort().map((date, index): FixedEvent => ({
    id: ids[index],
    title,
    startAt: zonedIso(date, draft.startTime, timeZone),
    endAt: zonedIso(endsNextDay(draft) ? addDays(date, 1) : date, draft.endTime, timeZone),
    category: draft.category,
    location: placeOf(draft),
    source: { kind: "manual", label: "Student entered" },
  }));
  // Also when clocks skip the hour the event would take place in.
  const lasts = events.every(({ endAt, startAt }) => Date.parse(endAt) > Date.parse(startAt));
  return lasts ? { events } : { problem: "The event must end after it starts." };
}
