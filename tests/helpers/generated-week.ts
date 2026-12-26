// Weeks made from a seed, for tests of what every plan must keep. A failure
// that names its seed can be replayed.

import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  SchedulingInput,
} from "../../lib/loadlens/types.ts";

/** Pseudo-random numbers from 0 up to 1, the same ones for the same seed. */
export function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export const SLOT = 15 * 60_000;
const WEEK_SLOTS = 7 * 24 * 4;
const START = Date.parse("2026-09-14T05:00:00Z"); // Monday 00:00 in Chicago
const source = { kind: "manual", label: "Generated" } as const;

/** A week of events, study hours and tasks in Chicago, the same one for the same seed. */
export function generatedWeek(seed: number): SchedulingInput {
  const next = seeded(seed);
  const pick = (count: number) => Math.floor(next() * count);
  const at = (slot: number) => new Date(START + slot * SLOT).toISOString();
  const fixedEvents: FixedEvent[] = Array.from({ length: pick(10) }, (_, index) => {
    const start = pick(WEEK_SLOTS - 12);
    return {
      id: `event-${index}`,
      title: `Event ${index}`,
      startAt: at(start),
      endAt: at(start + 1 + pick(12)),
      category: "class",
      source,
    };
  });
  const availability: AvailabilityWindow[] = Array.from({ length: 7 }, (_, day) => {
    const opens = day * 96 + 28 + pick(12); // between 7 and 10 AM
    return {
      id: `window-${day}`,
      startAt: at(opens),
      endAt: at(opens + 24 + pick(32)), // 6 to 14 hours later
      preference: pick(2) === 0 ? "preferred" : "allowed",
    };
  });
  const tasks: FlexibleTask[] = Array.from({ length: 1 + pick(7) }, (_, index) => {
    const slots = 1 + pick(16);
    const earliest = pick(WEEK_SLOTS / 2);
    const deadline = Math.min(WEEK_SLOTS, earliest + slots + pick(WEEK_SLOTS));
    return {
      id: `task-${index}`,
      title: `Task ${index}`,
      earliestStartAt: at(earliest),
      deadlineAt: at(deadline),
      estimatedMinutes: slots * 15,
      priority: (["must", "should", "could"] as const)[pick(3)],
      splitting:
        pick(2) === 0
          ? { allowed: false }
          : { allowed: true, minimumBlockMinutes: 15 * (1 + pick(slots)) },
      source,
      estimateConfirmed: true,
    };
  });
  return {
    fixedEvents,
    tasks,
    availability,
    settings: {
      timezone: "America/Chicago",
      horizonStartAt: at(0),
      horizonEndAt: at(WEEK_SLOTS),
      capacityReservePercent: pick(30),
      defaultTravelBufferMinutes: 0,
      workRhythm: (["early-bird", "flexible", "night-owl"] as const)[pick(3)],
    },
  };
}
