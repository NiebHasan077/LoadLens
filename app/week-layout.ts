// The measures of the week grids of both planners.
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
} from "@/lib/loadlens/calendar-display";

/** This makes a half hour 24 pixels tall, the least that WCAG 2.2 lets a button be. */
const PIXELS_PER_MINUTE = 0.8;
const HEADINGS_HEIGHT = 62;

export const DAY_HEIGHT = (CALENDAR_END_MINUTE - CALENDAR_START_MINUTE) * PIXELS_PER_MINUTE;
/** How much of a week is in view at a time, with the headings of its days. */
export const WINDOW_HEIGHT = HEADINGS_HEIGHT + CALENDAR_VISIBLE_MINUTES * PIXELS_PER_MINUTE;

/** How far down its day a minute is, in pixels. */
export function topOf(minute: number) {
  return (minute - CALENDAR_START_MINUTE) * PIXELS_PER_MINUTE;
}

/** Where something lies in its day, from one minute to another. */
export function placeInDay(startMinute: number, endMinute: number) {
  return { height: (endMinute - startMinute) * PIXELS_PER_MINUTE, top: topOf(startMinute) };
}
