export const CALENDAR_START_MINUTE = 6 * 60;
export const CALENDAR_END_MINUTE = 24 * 60;
export const CALENDAR_VISIBLE_MINUTES = 12 * 60;
export const LATEST_EDITABLE_MINUTE = CALENDAR_END_MINUTE - 1;

export function calendarHourMarks() {
  return Array.from(
    { length: (CALENDAR_END_MINUTE - CALENDAR_START_MINUTE) / 60 + 1 },
    (_, index) => CALENDAR_START_MINUTE / 60 + index,
  );
}

export function formatCalendarMinute(minute: number) {
  const minuteInDay = ((minute % CALENDAR_END_MINUTE) + CALENDAR_END_MINUTE) % CALENDAR_END_MINUTE;
  const hour = Math.floor(minuteInDay / 60);
  const minutes = minuteInDay % 60;
  const displayHour = hour === 0 ? 12 : hour > 12 ? hour - 12 : hour;
  return `${displayHour}:${minutes.toString().padStart(2, "0")} ${hour >= 12 ? "PM" : "AM"}`;
}

export function formatCalendarHour(hour: number) {
  return formatCalendarMinute(hour * 60).replace(":00", "");
}
