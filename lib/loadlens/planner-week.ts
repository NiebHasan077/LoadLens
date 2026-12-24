import type { AvailabilityWindow, PlanningSettings } from "./types.ts";
import { localDate, mondayOf, weekDates, zonedIso } from "./zoned-time.ts";

/** The seven local dates that a Weekly Planner shows, Monday first, and their time zone. */
export type PlannerWeek = { dates: string[]; timeZone: string };

/** The week that a planner's settings describe. */
export function weekOf(
  settings: Pick<PlanningSettings, "horizonStartAt" | "timezone">,
): PlannerWeek {
  const firstDate = localDate(settings.horizonStartAt, settings.timezone);
  return { dates: weekDates(mondayOf(firstDate)), timeZone: settings.timezone };
}

const LONGEST_HORIZON_MS = 7 * 24 * 60 * 60_000;

/**
 * Whether a horizon is no longer than seven days, as in every planner week.
 * The AI routes plan or measure each quarter hour of it before they check any
 * limit, so they refuse a longer one.
 */
export function isWithinAWeek(
  { horizonStartAt, horizonEndAt }: Pick<PlanningSettings, "horizonStartAt" | "horizonEndAt">,
) {
  return Date.parse(horizonEndAt) - Date.parse(horizonStartAt) <= LONGEST_HORIZON_MS;
}

/** The hours of every day in which flexible work is best planned. */
export const PREFERRED_HOURS = { startsAt: "09:00", endsAt: "20:00", label: "9 AM to 8 PM" } as const;

/** When flexible work may be planned on each day, and when it is best planned. */
export function studyHours({ dates, timeZone }: PlannerWeek): AvailabilityWindow[] {
  return dates.flatMap((date, day) => {
    const weekend = day > 4;
    return [
      {
        id: `allowed-${date}`,
        startAt: zonedIso(date, weekend ? "09:00" : "08:00", timeZone),
        endAt: zonedIso(date, weekend ? "21:00" : "22:00", timeZone),
        preference: "allowed" as const,
      },
      {
        id: `preferred-${date}`,
        startAt: zonedIso(date, PREFERRED_HOURS.startsAt, timeZone),
        endAt: zonedIso(date, PREFERRED_HOURS.endsAt, timeZone),
        preference: "preferred" as const,
      },
    ];
  });
}
