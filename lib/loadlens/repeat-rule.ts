import { addDays, daysBetween, weekdayIndex } from "./zoned-time.ts";

// How a calendar file says that an event repeats (the RRULE of RFC 5545), read
// for whole days: the time of day is the event's own. Every walk over the
// calendar here ends at the last date asked for, also for a rule that no date
// can meet, such as one for February 31.

const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] as const;
const WEEKDAYS = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

export type RepeatRule = {
  frequency: typeof FREQUENCIES[number];
  /** Every which day, week, month or year. */
  interval: number;
  /** How many times in all, or null for no such limit. */
  count: number | null;
  /** The last moment it may repeat, as the file writes it. `repeatDates` leaves that to its caller. */
  until: string | null;
  /** Days of the week, from 0 for Monday, each with its place in the month or year, or 0 for all of them. */
  weekdays: Array<{ day: number; nth: number }>;
  /** Days of the month, below 0 when counted from its end. */
  monthDays: number[];
  months: number[];
  /** Which of the days that a month or year yields, below 0 when counted from the last one. */
  positions: number[];
  /** The day that weeks begin on, from 0 for Monday. */
  weekStart: number;
};

/** The whole numbers of a list such as "1,-1", or null when one is not from 1 to `max`, or its negative. */
function readNumbers(list: string | undefined, max: number) {
  const numbers = list ? list.split(",").map((item) => /^[+-]?\d+$/.test(item) ? Number(item) : 0) : [];
  return numbers.every((number) => number !== 0 && Math.abs(number) <= max) ? numbers : null;
}

function readWeekdays(list: string | undefined) {
  const weekdays = (list ? list.split(",") : []).map((item) => {
    const [, nth, name] = /^([+-]?\d{1,2})?([A-Z]{2})$/.exec(item) ?? [];
    return { day: WEEKDAYS.indexOf(name), nth: Number(nth ?? 0) };
  });
  return weekdays.every(({ day }) => day >= 0) ? weekdays : null;
}

/** The rule, or null for one that is broken or that LoadLens does not know, such as "every hour". */
export function parseRepeatRule(value: string): RepeatRule | null {
  const parts = new Map(value.toUpperCase().split(";").map((part) => {
    const [name, ...rest] = part.trim().split("=");
    return [name, rest.join("=")] as const;
  }));
  const isKnown = [...parts.keys()].every((name) => /^(FREQ|INTERVAL|COUNT|UNTIL|WKST|BY(DAY|MONTHDAY|MONTH|SETPOS)|)$/.test(name));
  const frequency = FREQUENCIES.find((name) => name === parts.get("FREQ"));
  const [interval, count] = [readNumbers(parts.get("INTERVAL"), 1000), readNumbers(parts.get("COUNT"), 100_000)];
  const weekdays = readWeekdays(parts.get("BYDAY"));
  const monthDays = readNumbers(parts.get("BYMONTHDAY"), 31);
  const months = readNumbers(parts.get("BYMONTH"), 12);
  const positions = readNumbers(parts.get("BYSETPOS"), 366);
  const weekStart = WEEKDAYS.indexOf(parts.get("WKST") ?? "MO");
  if (!isKnown || !frequency || !interval || !count || !weekdays || !monthDays || !months || !positions || weekStart < 0) return null;
  if ([...interval, ...count, ...months].some((number) => number < 0)) return null;
  // "The second Monday" has a meaning only in a month or a year.
  if (weekdays.some(({ nth }) => nth !== 0) && (frequency === "DAILY" || frequency === "WEEKLY")) return null;
  return {
    frequency,
    interval: interval[0] ?? 1,
    count: count[0] ?? null,
    until: parts.get("UNTIL") || null,
    weekdays,
    monthDays,
    months,
    positions,
    weekStart,
  };
}

/** The first day of the month that comes a number of months after a date's own. */
function monthStart(date: string, monthsLater: number) {
  const [year, month] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + monthsLater, 1)).toISOString().slice(0, 10);
}

/** The first day of the year that comes a number of years after a date's own. */
function yearStart(date: string, yearsLater: number) {
  return `${String(Number(date.slice(0, 4)) + yearsLater).padStart(4, "0")}-01-01`;
}

/** The days of the period that comes `index` periods after the one that holds the first date. */
function daysOfPeriod({ frequency, weekStart }: RepeatRule, first: string, index: number) {
  const from = {
    DAILY: () => addDays(first, index),
    WEEKLY: () => addDays(first, index * 7 - (weekdayIndex(first) - weekStart + 7) % 7),
    MONTHLY: () => monthStart(first, index),
    YEARLY: () => yearStart(first, index),
  }[frequency]();
  const length = { DAILY: 1, WEEKLY: 7, MONTHLY: daysBetween(from, monthStart(from, 1)), YEARLY: daysBetween(from, yearStart(from, 1)) };
  return Array.from({ length: length[frequency] }, (_, day) => addDays(from, day));
}

/** Whether a date is the nth of its weekday between two dates, counted from the end when n is below 0. */
function isNth(date: string, nth: number, from: string, end: string) {
  return nth > 0
    ? Math.floor(daysBetween(from, date) / 7) + 1 === nth
    : Math.floor((daysBetween(date, end) - 1) / 7) + 1 === -nth;
}

/** Whether the rule names this date. What it leaves out, it takes from the first date. */
function names(rule: RepeatRule, first: string, date: string) {
  const { frequency, monthDays, months, weekdays } = rule;
  const [month, day] = [Number(date.slice(5, 7)), Number(date.slice(8))];
  if (months.length > 0 && !months.includes(month)) return false;
  if (monthDays.length === 0 && weekdays.length === 0) {
    if (frequency === "DAILY") return true;
    if (frequency === "WEEKLY") return weekdayIndex(date) === weekdayIndex(first);
    const isSameMonth = frequency === "MONTHLY" || months.length > 0 || date.slice(5, 7) === first.slice(5, 7);
    return isSameMonth && date.slice(8) === first.slice(8);
  }

  const nextMonth = monthStart(date, 1);
  const isMonthDay = monthDays.length === 0
    || monthDays.includes(day)
    || monthDays.includes(-daysBetween(date, nextMonth));
  const [from, end] = frequency === "YEARLY" && months.length === 0
    ? [yearStart(date, 0), yearStart(date, 1)]
    : [monthStart(date, 0), nextMonth];
  const isWeekday = weekdays.length === 0 || weekdays.some((weekday) =>
    weekday.day === weekdayIndex(date) && (weekday.nth === 0 || isNth(date, weekday.nth, from, end)));
  return isMonthDay && isWeekday;
}

/** No period is longer, so this many days always hold at least one of them. */
const LONGEST_PERIOD = { DAILY: 1, WEEKLY: 7, MONTHLY: 31, YEARLY: 366 };

/** The dates in a stretch of days, both ends included, on which an event that begins on `first` takes place. */
export function repeatDates(rule: RepeatRule, first: string, from: string, to: string) {
  const { count, frequency, interval, positions } = rule;
  // A count has to be followed from the first date. Without one, the years before `from` need no look.
  const passed = Math.floor(daysBetween(first, from) / LONGEST_PERIOD[frequency]);
  const start = count === null ? Math.max(0, Math.floor(passed / interval)) * interval : 0;

  const dates: string[] = [];
  let left = count ?? Infinity;
  for (let index = start; ; index += interval) {
    const days = daysOfPeriod(rule, first, index);
    if (days[0] > to) return dates;
    const named = days.filter((date) => names(rule, first, date));
    const chosen = positions.length === 0
      ? named
      : named.filter((_, place) => positions.includes(place + 1) || positions.includes(place - named.length));
    for (const date of chosen) {
      if (date < first) continue;
      if (left === 0 || date > to) return dates;
      left -= 1;
      if (date >= from) dates.push(date);
    }
  }
}
