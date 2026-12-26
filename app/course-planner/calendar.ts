// Layout constants and time formatting shared by the Course Planner's parts.
import type { CourseSection } from "@/lib/loadlens/course-planner";
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  formatCalendarMinute,
} from "@/lib/loadlens/calendar-display";

export const DISPLAY_START = CALENDAR_START_MINUTE;
export const DISPLAY_END = CALENDAR_END_MINUTE;
export const PIXELS_PER_MINUTE = 0.8;
const CALENDAR_HEADER_HEIGHT = 62;
export const CALENDAR_VIEWPORT_HEIGHT =
  CALENDAR_HEADER_HEIGHT + CALENDAR_VISIBLE_MINUTES * PIXELS_PER_MINUTE;

export const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri"];

export function formatMinute(minute: number) {
  return formatCalendarMinute(minute);
}

export function meetingSummary(course: CourseSection) {
  const groups = new Map<string, string[]>();
  course.meetings.forEach((meeting) => {
    const time = `${formatMinute(meeting.startMinute)}–${formatMinute(meeting.endMinute)}`;
    groups.set(time, [...(groups.get(time) ?? []), DAY_SHORT[meeting.day]]);
  });
  return [...groups.entries()]
    .map(([time, days]) => `${days.join("/")} · ${time}`)
    .join("; ");
}
