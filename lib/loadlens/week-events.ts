import { weekOf } from "./planner-week.ts";
import { changeRoutine, isRoutineEvent } from "./routines.ts";
import type { WeekContents } from "./starting-week.ts";
import type { FixedEvent } from "./types.ts";

// What a change of one event changes in its week. Meals and commutes are no
// events of their own there: the week holds only how they differ from LoadLens's.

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

export function withoutEvent({ coreFixedEvents, routineExceptions }: WeekContents, id: string): Partial<WeekContents> {
  return isRoutineEvent({ id })
    ? { routineExceptions: { ...routineExceptions, [id]: null } }
    : { coreFixedEvents: coreFixedEvents.filter((event) => event.id !== id) };
}
