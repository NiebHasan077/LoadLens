// Layout constants and formatting shared by the Weekly Planner's week views.

import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  formatCalendarMinute,
} from "@/lib/loadlens/calendar-display";

export const DISPLAY_START_MINUTES = CALENDAR_START_MINUTE;
export const DISPLAY_END_MINUTES = CALENDAR_END_MINUTE;
export const PIXELS_PER_MINUTE = 0.78;
const CALENDAR_HEADER_HEIGHT = 62;
export const CALENDAR_VIEWPORT_HEIGHT =
  CALENDAR_HEADER_HEIGHT + CALENDAR_VISIBLE_MINUTES * PIXELS_PER_MINUTE;
export const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

export const sourceLabels = {
  "mock-university": "University",
  "mock-canvas": "Canvas",
  manual: "Personal",
};

export function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder}m`;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

export function formatTime(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

export function localDayKey(value: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function localMinutes(value: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

export function localRangeEndMinutes(startAt: string, endAt: string) {
  const endMinute = localMinutes(endAt);
  return endMinute === 0 && localDayKey(startAt) !== localDayKey(endAt)
    ? DISPLAY_END_MINUTES
    : endMinute;
}

export function formatMinuteOfDay(minute: number) {
  return formatCalendarMinute(minute);
}
