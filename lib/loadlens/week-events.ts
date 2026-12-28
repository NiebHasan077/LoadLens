import { weekOf } from "./planner-week.ts";
import { changeRoutine, isRoutineEvent } from "./routines.ts";
import { takingPlace } from "./source.ts";
import type { WeekContents } from "./starting-week.ts";
import type { FixedEvent } from "./types.ts";

// What a change of one event changes in its week. Meals and commutes are no
// events of their own there: the week holds only how they differ from LoadLens's.

export type WeekEvents = Pick<WeekContents, "cancelled" | "coreFixedEvents">;

/** What is known of a cancelled event where it is only named, as in a question to the Coach. */
export type CancelledEvent = Pick<FixedEvent, "endAt" | "id" | "startAt" | "title">;

export function asCancelled({ endAt, id, startAt, title }: FixedEvent): CancelledEvent {
  return { endAt, id, startAt, title };
}

/** The events of a week and those that are cancelled in it, which the week after has all the same. */
export function eventsWithCancelled({ cancelled = [], coreFixedEvents }: WeekEvents) {
  return [...coreFixedEvents, ...cancelled];
}

/** The week with this event, which takes the place of the one with its id if there is one. */
export function withEvent(
  { coreFixedEvents, routineExceptions, settings }: WeekContents,
  saved: FixedEvent,
): Partial<WeekContents> {
  if (isRoutineEvent(saved)) {
    return { routineExceptions: changeRoutine(routineExceptions, saved, coreFixedEvents, weekOf(settings)) };
  }
  const isKnown = coreFixedEvents.some(({ id }) => id === saved.id);
  return {
    coreFixedEvents: isKnown
      ? coreFixedEvents.map((event) => event.id === saved.id ? saved : event)
      : [...coreFixedEvents, saved],
  };
}

/** The week without a class or work shift that does not take place this time. The week after has it again. */
export function withCancelled({ cancelled = [], coreFixedEvents }: WeekEvents, id: string): WeekEvents {
  return {
    cancelled: [...cancelled, ...coreFixedEvents.filter((event) => event.id === id)],
    coreFixedEvents: coreFixedEvents.filter((event) => event.id !== id),
  };
}

/** The week with a cancelled class or work shift that takes place after all. */
export function withPutBack({ cancelled = [], coreFixedEvents }: WeekEvents, id: string): WeekEvents {
  const back = cancelled.filter((event) => event.id === id);
  return {
    cancelled: cancelled.filter((event) => event.id !== id),
    coreFixedEvents: [...coreFixedEvents, ...back.map((event) => ({ ...event, source: takingPlace(event.source) }))],
  };
}

export function withoutEvent({ coreFixedEvents, routineExceptions }: WeekContents, id: string): Partial<WeekContents> {
  return isRoutineEvent({ id })
    ? { routineExceptions: { ...routineExceptions, [id]: null } }
    : { coreFixedEvents: coreFixedEvents.filter((event) => event.id !== id) };
}
