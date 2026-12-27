import { nullable, object, oneOf, string, type Infer } from "./contract.ts";
import type { PartOfDay } from "./types.ts";
import { addDays, isClockTime, isDate, zonedIso } from "./zoned-time.ts";

// The deadline of a task that a student describes in their own words. A model
// reports the day, and an hour only when the student says one. When they say
// none, the code here chooses it, and the form asks them to check it.

const END_OF_DAY = "23:59";

/** When each part of a day starts and ends. No work is planned before 8 AM. */
const HOURS: Record<PartOfDay, { start: string; end: string }> = {
  morning: { start: "08:00", end: "12:00" },
  afternoon: { start: "12:00", end: "17:00" },
  evening: { start: "17:00", end: END_OF_DAY },
};

export const DEADLINE_IN_WORDS = object({
  date: string("The day that the student names, as YYYY-MM-DD."),
  time: nullable(
    string(),
    "The clock time that the student gives, as HH:MM from 00:00 to 23:59, otherwise null.",
  ),
  partOfDay: nullable(
    oneOf(["morning", "afternoon", "evening"]),
    "The part of that day that the student names, otherwise null.",
  ),
  doneBy: oneOf(
    ["start", "end"],
    "start when the work has to be done before that day, or that part of it, begins, " +
      "and end when it may still be done in it.",
  ),
});

/** The deadline that the words mean, and in words the hour that LoadLens chose for it when they name none. */
export function deadlineOf(
  { date, doneBy, partOfDay, time }: Infer<typeof DEADLINE_IN_WORDS>,
  timeZone: string,
): { deadlineAt: string; chosenHour: string | null } {
  if (!isDate(date) || (time !== null && !isClockTime(time))) throw new Error("Deadline is invalid");
  if (time !== null) return { deadlineAt: zonedIso(date, time, timeZone), chosenHour: null };
  if (partOfDay !== null) {
    return {
      deadlineAt: zonedIso(date, HOURS[partOfDay][doneBy], timeZone),
      chosenHour: `the ${doneBy} of that ${partOfDay}`,
    };
  }
  return doneBy === "start"
    ? { deadlineAt: zonedIso(addDays(date, -1), END_OF_DAY, timeZone), chosenHour: "the end of the day before" }
    : { deadlineAt: zonedIso(date, END_OF_DAY, timeZone), chosenHour: "the end of that day" };
}
