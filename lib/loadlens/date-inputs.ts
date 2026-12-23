import { localDate, localMinuteOfDay, zonedIso } from "./zoned-time.ts";

// Converts between stored times and the values of date and time inputs,
// "YYYY-MM-DDTHH:MM", which the browser shows and reads as local times.

export function toLocalInput(value: string | null, timeZone: string) {
  if (!value) return "";
  const minute = localMinuteOfDay(value, timeZone);
  const hours = String(Math.floor(minute / 60)).padStart(2, "0");
  const minutes = String(minute % 60).padStart(2, "0");
  return `${localDate(value, timeZone)}T${hours}:${minutes}`;
}

export function fromLocalInput(value: string, timeZone: string) {
  const [date, time] = value.split("T");
  return new Date(zonedIso(date, time, timeZone)).toISOString();
}
