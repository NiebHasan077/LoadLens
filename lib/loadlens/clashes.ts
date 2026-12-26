import { overlaps, SLOT_MS } from "./scheduling-helpers.ts";
import type { FixedEvent, Plan, ScheduledTaskBlock } from "./types.ts";

/** Two events that overlap, the earlier one first, and the time they share. */
export type Clash = { events: [FixedEvent, FixedEvent]; startAt: string; endAt: string };

/** The clashes that a plan reports between these events. */
export function clashesOf(plan: Pick<Plan, "issues">, events: FixedEvent[]): Clash[] {
  return plan.issues
    .filter((issue) => issue.code === "fixed-event-overlap")
    .flatMap(({ relatedIds }) => {
      const [earlier, later] = relatedIds.map((id) => events.find((event) => event.id === id));
      if (!earlier || !later) return [];
      const endsFirst = Date.parse(earlier.endAt) < Date.parse(later.endAt) ? earlier : later;
      return [{ events: [earlier, later], startAt: later.startAt, endAt: endsFirst.endAt }];
    });
}

/** An event on top of a block in progress, which keeps its time, and the time they share. */
export type Interruption = {
  block: ScheduledTaskBlock;
  event: FixedEvent;
  startAt: string;
  endAt: string;
  /** The quarter hour at which the work has to end for the event. It is the start of the block when no time is left. */
  workEndAt: string;
};

/** The events that lie on work which has started and is not over at `now`, the first one first. */
export function interruptionsOf(
  started: readonly ScheduledTaskBlock[],
  events: readonly FixedEvent[],
  now: number,
): Interruption[] {
  return started.flatMap((block) => events.flatMap((event) => {
    const [blockStart, blockEnd, eventStart, eventEnd] =
      [block.startAt, block.endAt, event.startAt, event.endAt].map(Date.parse);
    if (Math.min(blockEnd, eventEnd) <= now || !overlaps(blockStart, blockEnd, eventStart, eventEnd)) return [];
    const workEnd = Math.floor(eventStart / SLOT_MS) * SLOT_MS;
    return [{
      block,
      event,
      startAt: eventStart > blockStart ? event.startAt : block.startAt,
      endAt: eventEnd < blockEnd ? event.endAt : block.endAt,
      workEndAt: workEnd > blockStart ? new Date(workEnd).toISOString() : block.startAt,
    }];
  })).sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));
}
