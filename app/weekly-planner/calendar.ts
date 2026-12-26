// Labels and formatting shared by the Weekly Planner's week views.

import { formatCalendarMinute } from "@/lib/loadlens/calendar-display";
import type { SourceReference } from "@/lib/loadlens/types";

export const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const sourceLabels = {
  "mock-university": "University",
  "mock-canvas": "Canvas",
  calendar: "Calendar",
  syllabus: "Syllabus",
  manual: "Personal",
};

/** Whether an item is sample data. The student can change that, but not delete it. */
export function isSample({ kind }: SourceReference) {
  return kind === "mock-university" || kind === "mock-canvas";
}

export function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder}m`;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

export function formatMinuteOfDay(minute: number) {
  return formatCalendarMinute(minute);
}
