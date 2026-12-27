// Labels and formatting shared by the Weekly Planner's week views.

import { formatCalendarMinute } from "@/lib/loadlens/calendar-display";

export const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export const sourceLabels = {
  "mock-university": "University",
  "mock-canvas": "Canvas",
  calendar: "Calendar",
  syllabus: "Syllabus",
  manual: "Personal",
};

export function formatMinuteOfDay(minute: number) {
  return formatCalendarMinute(minute);
}
