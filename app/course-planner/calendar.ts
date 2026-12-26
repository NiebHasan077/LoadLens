// Labels and time formatting shared by the Course Planner's parts.
import type { CourseSection } from "@/lib/loadlens/course-planner";
import { formatCalendarMinute } from "@/lib/loadlens/calendar-display";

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
