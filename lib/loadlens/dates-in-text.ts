import { wordsOf } from "./passages.ts";
import { daysBetween, isDate, weekdayIndex } from "./zoned-time.ts";

// What a passage says about a date and a time zone, so that the code can check
// what a model read in it.

const WEEKDAYS = [/ mon(day)? /, / tue(s|sday)? /, / wed(s|nesday)? /, / thu(r|rs|rsday)? /, / fri(day)? /, / sat(urday)? /, / sun(day)? /];

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A text with the years in full that it cuts short, as in "10/14/26" and "2026/27". */
function withFullYears(text: string) {
  return text
    .replace(/\b(\d\d?([/.-])\d\d?\2)(\d\d)\b/g, (_, day, _separator, year) => `${day}20${year}`)
    .replace(/\b(20(\d\d) ?[-–/] ?)(\d\d)\b/g, (both, first, year, next) =>
      Number(next) === Number(year) + 1 ? `${first}20${next}` : both);
}

/** The years that a text names, such as 2026 and 2027 in "Fall 2026" and "2026/27". */
export function yearsIn(text: string) {
  return [...withFullYears(text).matchAll(/(?:^|\D)(20\d\d)(?!\d)/g)].map(([, year]) => year);
}

/** Finds a day of the year in the words of a passage, with the year if one stands beside it. */
function mentionOf(date: string) {
  const [, month, day] = date.split("-").map(Number);
  const name = `${MONTHS[month - 1]}\\p{L}*`;
  const nth = "(?:st|nd|rd|th)?";
  const number = `0?${day}${nth}`;
  const forms = [
    `${name}(?: \\d\\d?${nth}| and)* ${number}`,
    `${number}(?: of)? ${name}`,
    `0?${month} ${number}`,
    `${number} 0?${month}`,
    `0?${month} [月월] ${number} [日일]`,
  ];
  return new RegExp(` (?:(20\\d\\d) (?:[年년] )?)?(?:${forms.join("|")}) (?:(20\\d\\d) )?`, "u");
}

/**
 * Whether a passage settles a date, as in "Oct 14", "Oct 7 and 14", "14 October",
 * "10/14/26" or "10月14日". A weekday in it has to be the date's own. Without a
 * year it means one of the years that the whole text names, and where that leaves
 * more than one, the one that brings the day closest to today.
 */
export function settlesDate(
  passage: string,
  date: string,
  { today, years }: { today: string; years: readonly string[] },
) {
  const words = wordsOf(withFullYears(passage));
  const weekdays = WEEKDAYS.map((weekday) => weekday.test(words));
  const isPossible = (day: string) =>
    isDate(day) && (weekdays[weekdayIndex(day)] || !weekdays.includes(true));
  const mention = mentionOf(date).exec(words);
  if (!mention || !isPossible(date)) return false;
  const statedYear = mention[1] ?? mention[2];
  if (statedYear) return date.startsWith(statedYear);

  const days = [-1, 0, 1]
    .map((more) => `${Number(today.slice(0, 4)) + more}${date.slice(4)}`)
    .filter(isPossible);
  const named = days.filter((day) => years.includes(day.slice(0, 4)));
  const distance = (day: string) => Math.abs(daysBetween(today, day));
  const [closest] = (named.length > 0 ? named : days).sort((left, right) => distance(left) - distance(right));
  return closest === date;
}

/** A time with a zone of the United States behind it, as in "11:59 PM ET" or "5 p.m. (EST)". */
const TIME_IN_ZONE = /(?:\d:\d\d|[AaPp]\.?[Mm]\.?)[\s(]*((?:AK|[ECMPH])[SD]?T|UTC)\b/;

/** Whether a passage gives its time in another zone than the one with this short name, such as CST. */
export function namesOtherZone(passage: string, zoneName: string) {
  const [, name] = TIME_IN_ZONE.exec(passage) ?? [];
  // ET, EST and EDT stand for the same clocks.
  const withoutSeason = (short: string) => short.replace(/[SD]T$/, "T");
  return name !== undefined && withoutSeason(name) !== withoutSeason(zoneName);
}
