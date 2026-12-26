import type { FixedEvent, Plan } from "./types.ts";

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
