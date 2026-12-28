// What a calendar offers a student in the week of December 21, 2026, and what they make of it.

import assert from "node:assert/strict";
import { timesLabel } from "../../lib/loadlens/calendar-display.ts";
import {
  offersIn,
  withOffers,
  type ImportTarget,
  type Offer,
  type WeekItems,
} from "../../lib/loadlens/calendar-import.ts";
import type { FixedEvent, PlanningSettings } from "../../lib/loadlens/types.ts";
import { icsText, ORIENTATION, SPRING } from "./calendar-import.ts";
import { at, TUESDAY, week } from "./december-week.ts";

export const { settings } = week([]);
/** Tuesday morning, when one class of the week is over. */
export const NOW = Date.parse(at(TUESDAY, "10:07"));
export const EMPTY: WeekItems = { coreFixedEvents: [], drafts: [], tasks: [] };

/** A file of the whole calendar with these events, which goes on for months. */
export const school = (...events: string[][]) => icsText(ORIENTATION, ...events, SPRING);

/** As Canvas writes the lab of one date: each with an id of its own. */
export const canvasLab = (id: number, date: string, hour = "19") =>
  [`UID:event-calendar-event-${id}`, `DTSTART:${date}T${hour}0000Z`, "DURATION:PT1H50M", "SUMMARY:Organic Lab"];

type Situation = Partial<Pick<ImportTarget, "decisions" | "otherWeek">> & {
  isCanvas?: boolean;
  now?: number;
  settings?: PlanningSettings;
};

/** What this calendar offers a student with this week. */
export function read(text: string, current: WeekItems, situation: Situation = {}) {
  const { decisions = [], isCanvas = false, now = NOW, otherWeek } = situation;
  const found = offersIn(text, isCanvas, { current, decisions, otherWeek, settings: situation.settings ?? settings }, now);
  assert.ok(found, "the text is not read as a calendar");
  return found.offers;
}

/** The week once the student has taken what this calendar offers, with the ticks as they are at first. */
export function taking(text: string, current: WeekItems = EMPTY, situation: Situation = {}) {
  return withOffers(current, read(text, current, situation), situation.settings ?? settings, situation.now ?? NOW);
}

/** The offers of what is gone: each title with its times, whether it comes again and whether it has a tick. */
export function goneIn(offers: Offer[]) {
  return offers.flatMap((offer) => {
    if (offer.kind !== "gone") return [];
    const events = offer.items.filter((item): item is FixedEvent => "startAt" in item);
    const when = timesLabel(events, settings.timezone) || offer.items.map((item) => "deadlineAt" in item && item.deadlineAt).join();
    return [[offer.title, when, offer.comesAgain, offer.isTaken]];
  });
}

export const titlesOf = (items: Array<{ title: string }>) => items.map(({ title }) => title);
/** The offers in short: what each one is, its title and whether it has a tick. */
export const kinds = (offers: Offer[]) => offers.map(({ isTaken, kind, title }) => [kind, title, isTaken]);
/** When the events of a week start, without those that are cancelled. */
export const startsIn = ({ coreFixedEvents }: Pick<WeekItems, "coreFixedEvents">) =>
  coreFixedEvents.map(({ startAt }) => startAt.slice(0, 16)).sort();
