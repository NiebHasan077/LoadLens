import type { ImportedItem } from "./calendar-file.ts";
import type { Offer, WeekItem } from "./calendar-import.ts";
import { timeOf } from "./calendar-match.ts";

// What the student has decided about the items of their Canvas calendar, which
// LoadLens reads again and again. A decision is a text that names the item.

/** The most decisions about calendar items that a saved week holds, so that it always has room for its items. */
export const MOST_DECISIONS = 500;
const WEEK_MS = 7 * 24 * 60 * 60_000;

/** Names an item at its time, so that a decision about it ends when the calendar moves it. */
export function decisionOn(item: ImportedItem) {
  return `${timeOf(item)} ${item.id}`;
}

/** The decision on what the week has from a calendar, from when the student took it at the time that it had then. */
function decisionToTake({ source }: WeekItem) {
  return `${source.externalTime} ${source.externalId}`;
}

/** The decision to keep something that its calendar has no longer. */
export function decisionToKeep({ source }: WeekItem) {
  return `${source.externalTime} kept ${source.externalId}`;
}

/** When the time of a decision is over. */
function endOf(decision: string) {
  return Date.parse(decision.split(" ")[0].split("/").at(-1) ?? "");
}

/**
 * What the student has decided about a calendar's items once they add these
 * offers: what they take, and what they leave out although it had a tick. The
 * next import offers those items without one, also when an item was added and
 * then deleted. What has left the week or moved in it with its calendar is news
 * once it is there again, but not what the calendar still has or what is over. A
 * decision is kept until a week after its time, or until there are MOST_DECISIONS
 * newer ones.
 */
export function decidedAfter(decided: readonly string[], offers: readonly Offer[], now: number) {
  const left = offers.filter(({ isTaken }) => isTaken).flatMap((offer) =>
    offer.kind === "gone" ? offer.items : offer.kind === "change" ? [offer.current] : []);
  const made = offers.filter(({ isSuggested, isTaken }) => isSuggested || isTaken).flatMap((offer) => {
    switch (offer.kind) {
      case "gone": return offer.isTaken ? offer.entries.map(decisionOn) : offer.items.map(decisionToKeep);
      case "events": return offer.events.map(decisionOn);
      default: return [decisionOn(offer.item)];
    }
  });
  const isNewAgain = new Set(left.map(decisionToTake).filter((decision) => endOf(decision) > now));
  return [...new Set([...decided, ...made])]
    .filter((decision) => !isNewAgain.has(decision) && endOf(decision) > now - WEEK_MS)
    .slice(-MOST_DECISIONS);
}

/** The decisions for a new week with these copies of events. What the student keeps, they keep there too. */
export function decidedForCopies(
  decided: readonly string[],
  copies: ReadonlyArray<{ copy: WeekItem; event: WeekItem }>,
) {
  const kept = copies.filter(({ event }) => decided.includes(decisionToKeep(event))).map(({ copy }) => decisionToKeep(copy));
  return [...new Set([...decided, ...kept])].slice(-MOST_DECISIONS);
}
