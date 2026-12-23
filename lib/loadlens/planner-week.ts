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
        startAt: zonedIso(date, "09:00", timeZone),
        endAt: zonedIso(date, "20:00", timeZone),
        preference: "preferred" as const,
      },
    ];
  });
}
