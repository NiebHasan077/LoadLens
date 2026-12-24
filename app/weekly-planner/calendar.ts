// Layout constants and formatting shared by the Weekly Planner's week views.

import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  formatCalendarMinute,
} from "@/lib/loadlens/calendar-display";
import type { SourceReference } from "@/lib/loadlens/types";
import { weekdayIndex } from "@/lib/loadlens/zoned-time";

export const DISPLAY_START_MINUTES = CALENDAR_START_MINUTE;
export const DISPLAY_END_MINUTES = CALENDAR_END_MINUTE;
export const PIXELS_PER_MINUTE = 0.78;
const CALENDAR_HEADER_HEIGHT = 62;
export const CALENDAR_VIEWPORT_HEIGHT =
  CALENDAR_HEADER_HEIGHT + CALENDAR_VISIBLE_MINUTES * PIXELS_PER_MINUTE;
export const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The day of a local date, such as "Thursday". */
export function dayName(date: string) {
  return DAY_NAMES[weekdayIndex(date)];
}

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
