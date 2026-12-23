import type { PlannerWeek } from "./planner-week.ts";
import type { FixedEvent } from "./types.ts";
import { localDate, zonedIso } from "./zoned-time.ts";

// The built-in Routine Templates: a commute around each stretch of campus
// events and lunch, on weekdays, and dinner every day.

const COMMUTE_MINUTES = 30;
const CAMPUS_SESSION_GAP_MINUTES = 120;
const LUNCH_DURATION_MINUTES = 30;
const LUNCH_WINDOW_START = "11:30";
const LUNCH_WINDOW_END = "14:00";
const LUNCH_PREFERRED_START = "12:15";
const DINNER_START = "18:30";
const DINNER_END = "19:00";

const ROUTINE_SOURCE = {
  kind: "manual" as const,
  label: "Routine template",
};

/** A student's change to one routine, by its id: the event as changed, or null once deleted. */
export type RoutineExceptions = Record<string, FixedEvent | null>;

export function isRoutineEvent({ id }: { id: string }) {
  return id.startsWith("routine-");
}

/** Whether a routine is one way of a trip to campus. Any other routine is a meal. */
export function isCommute({ id }: { id: string }) {
  return id.startsWith("routine-commute-");
}

function routineEvent({
  id,
  title,
  start,
  end,
  category,
  location,
}: {
  id: string;
  title: string;
  start: number;
  end: number;
  category: FixedEvent["category"];
  location: FixedEvent["location"];
}): FixedEvent {
  return {
    id,
    title,
    startAt: new Date(start).toISOString(),
    endAt: new Date(end).toISOString(),
    category,
    location,
    source: ROUTINE_SOURCE,
  };
}

function overlaps(startA: number, endA: number, startB: number, endB: number) {
  return startA < endB && startB < endA;
}

function campusSessions(events: FixedEvent[], date: string, timeZone: string) {
  const commitments = events
    .filter(
      (candidate) =>
        candidate.location === "campus" && localDate(candidate.startAt, timeZone) === date,
    )
    .map((candidate) => ({
      start: Date.parse(candidate.startAt),
      end: Date.parse(candidate.endAt),
    }))
    .sort((left, right) => left.start - right.start);

  const sessions: Array<{ start: number; end: number }> = [];
  commitments.forEach((commitment) => {
    const current = sessions.at(-1);
    if (
      !current ||
      commitment.start - current.end >= CAMPUS_SESSION_GAP_MINUTES * 60_000
    ) {
      sessions.push({ ...commitment });
      return;
    }
    current.end = Math.max(current.end, commitment.end);
  });
  return sessions;
}

function commutes(events: FixedEvent[], date: string, timeZone: string) {
  return campusSessions(events, date, timeZone).flatMap((session, index) => [
    routineEvent({
      id: `routine-commute-in-${date}-${index + 1}`,
      title: "Commute to campus",
      start: session.start - COMMUTE_MINUTES * 60_000,
      end: session.start,
      category: "travel",
      location: "off-campus",
    }),
    routineEvent({
      id: `routine-commute-out-${date}-${index + 1}`,
      title: "Commute home",
      start: session.end,
      end: session.end + COMMUTE_MINUTES * 60_000,
      category: "travel",
      location: "off-campus",
    }),
  ]);
}

function lunch(events: FixedEvent[], date: string, timeZone: string) {
  const windowStart = Date.parse(zonedIso(date, LUNCH_WINDOW_START, timeZone));
  const windowEnd = Date.parse(zonedIso(date, LUNCH_WINDOW_END, timeZone));
  const preferredStart = Date.parse(zonedIso(date, LUNCH_PREFERRED_START, timeZone));
  const duration = LUNCH_DURATION_MINUTES * 60_000;
  const occupied = events.filter((candidate) => localDate(candidate.startAt, timeZone) === date);
  const candidates: number[] = [];

  for (let start = windowStart; start + duration <= windowEnd; start += 15 * 60_000) {
    const end = start + duration;
    if (
      occupied.every(
        (candidate) =>
          !overlaps(start, end, Date.parse(candidate.startAt), Date.parse(candidate.endAt)),
      )
    ) {
      candidates.push(start);
    }
  }
  candidates.sort(
    (left, right) =>
      Math.abs(left - preferredStart) - Math.abs(right - preferredStart) || left - right,
  );
  const start = candidates[0] ?? preferredStart;
  return routineEvent({
    id: `routine-lunch-${date}`,
    title: "Lunch",
    start,
    end: start + duration,
    category: "personal",
    location: "campus",
  });
}

function dinner(date: string, timeZone: string): FixedEvent {
  return {
    id: `routine-dinner-${date}`,
    title: "Dinner",
    startAt: zonedIso(date, DINNER_START, timeZone),
    endAt: zonedIso(date, DINNER_END, timeZone),
    location: "home",
    category: "personal",
    source: ROUTINE_SOURCE,
  };
}

/**
 * The week's own events followed by the routines that its Routine Templates
 * add, each as `exceptions` changed it.
 */
export function withRoutines(
  events: FixedEvent[],
  exceptions: RoutineExceptions,
  { dates, timeZone }: PlannerWeek,
) {
  const weekdayRoutines = dates.slice(0, 5).flatMap((date) => {
    const travel = commutes(events, date, timeZone);
    return [...travel, lunch([...events, ...travel], date, timeZone)];
  });
  const dinners = dates.map((date) => dinner(date, timeZone));
  const routines = [...weekdayRoutines, ...dinners].flatMap((routine) => {
    if (!Object.hasOwn(exceptions, routine.id)) return [routine];
    const exception = exceptions[routine.id];
    return exception ? [exception] : [];
  });
  return [...events, ...routines];
}

function isAsInTemplate(routine: FixedEvent, template: FixedEvent) {
  return routine.title === template.title
    && routine.category === template.category
    && routine.location === template.location
    && Date.parse(routine.startAt) === Date.parse(template.startAt)
    && Date.parse(routine.endAt) === Date.parse(template.endAt);
}

/**
 * The exceptions with one routine of the week changed. A routine changed back
 * to its template is no exception any more, so it moves with the week's
 * events again.
 */
export function changeRoutine(
  exceptions: RoutineExceptions,
  changed: FixedEvent,
  events: FixedEvent[],
  week: PlannerWeek,
): RoutineExceptions {
  const template = withRoutines(events, {}, week).find(({ id }) => id === changed.id);
  if (!template || !isAsInTemplate(changed, template)) {
    return { ...exceptions, [changed.id]: changed };
  }
  return Object.fromEntries(Object.entries(exceptions).filter(([id]) => id !== changed.id));
}
