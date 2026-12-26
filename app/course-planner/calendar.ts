// Labels and time formatting shared by the Course Planner's parts.
import { formatCalendarMinute } from "@/lib/loadlens/calendar-display";

export const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export function formatMinute(minute: number) {
  return formatCalendarMinute(minute);
}
