import type { PlannerWeek } from "./planner-week.ts";
import type { FixedEvent, LocationKind } from "./types.ts";
import { localDate, zonedIso } from "./zoned-time.ts";

// The built-in Routine Templates: a commute around each stretch of campus
// events and lunch, on weekdays, and dinner every day.

const COMMUTE_MINUTES = 30;
const CAMPUS_SESSION_GAP_MINUTES = 120;
const MEAL_MINUTES = 30;
const MEAL_STEP_MINUTES = 15;

/** A meal's usual time and place, and the hours it can move in to make room for events. */
type Meal = {
  kind: "lunch" | "dinner";
  title: string;
  usualStart: string;
  windowStart: string;
  windowEnd: string;
  location: LocationKind;
};
const LUNCH: Meal = {
  kind: "lunch",
  title: "Lunch",
  usualStart: "12:15",
  windowStart: "11:30",
  windowEnd: "14:00",
  location: "campus",
};
const DINNER: Meal = {
  kind: "dinner",
  title: "Dinner",
  usualStart: "18:30",
  windowStart: "17:00",
  windowEnd: "21:00",
  location: "home",
};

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

/** One routine of the week as its template has it. A meal without room for it has no instance. */
type Routine = {
  id: string;
  date: string;
  title: string;
  latestEnd: number;
  instance: FixedEvent | null;
};

/** The meal at the free half hour nearest to its usual time, or without an instance if its hours are full. */
function mealOn(date: string, meal: Meal, events: FixedEvent[], timeZone: string): Routine {
  const [usualStart, windowStart, windowEnd] = [meal.usualStart, meal.windowStart, meal.windowEnd]
    .map((time) => Date.parse(zonedIso(date, time, timeZone)));
  const duration = MEAL_MINUTES * 60_000;
  const busy = events
    .map((event) => ({ start: Date.parse(event.startAt), end: Date.parse(event.endAt) }))
    .filter(({ start, end }) => overlaps(start, end, windowStart, windowEnd));
  const free: number[] = [];
  for (let start = windowStart; start + duration <= windowEnd; start += MEAL_STEP_MINUTES * 60_000) {
    if (!busy.some((event) => overlaps(start, start + duration, event.start, event.end))) free.push(start);
  }
  const [start] = free.sort(
    (left, right) => Math.abs(left - usualStart) - Math.abs(right - usualStart) || left - right,
  );
  const id = `routine-${meal.kind}-${date}`;
  const { location, title } = meal;
  return {
    id,
    date,
    title,
    latestEnd: windowEnd,
    instance: start === undefined
      ? null
      : routineEvent({ id, title, start, end: start + duration, category: "personal", location }),
  };
}

function routinesOf(events: FixedEvent[], { dates, timeZone }: PlannerWeek): Routine[] {
  const days = dates.map((date, day) => {
    const isWeekday = day < 5;
    const travel = isWeekday ? commutes(events, date, timeZone) : [];
    const commitments = [...events, ...travel];
    return {
      weekday: [
        ...travel.map((instance) => ({
          id: instance.id,
          date,
          title: instance.title,
          latestEnd: Date.parse(instance.endAt),
          instance,
        })),
        ...(isWeekday ? [mealOn(date, LUNCH, commitments, timeZone)] : []),
      ],
      dinner: mealOn(date, DINNER, commitments, timeZone),
    };
  });
  return [...days.flatMap(({ weekday }) => weekday), ...days.map(({ dinner }) => dinner)];
}

/**
 * The week's own events followed by the routines that its Routine Templates
 * add, each as `exceptions` changed it.
 */
export function withRoutines(
  events: FixedEvent[],
  exceptions: RoutineExceptions,
  week: PlannerWeek,
) {
  const routines = routinesOf(events, week).flatMap(({ id, instance }) => {
    const routine = Object.hasOwn(exceptions, id) ? exceptions[id] : instance;
    return routine ? [routine] : [];
  });
  return [...events, ...routines];
}

/** A meal that the events of its day leave no time for. */
export type MissedMeal = { date: string; title: string };

/** The missed meals from an instant on, apart from those the student changed or deleted. */
export function missedMeals(
  events: FixedEvent[],
  exceptions: RoutineExceptions,
  week: PlannerWeek,
  from: number,
): MissedMeal[] {
  return routinesOf(events, week)
    .filter(({ id, instance, latestEnd }) =>
      !instance && latestEnd > from && !Object.hasOwn(exceptions, id))
    .map(({ date, title }) => ({ date, title }));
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
