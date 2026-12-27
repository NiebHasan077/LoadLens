import { SLOT_MINUTES } from "./scheduling-helpers.ts";

// How long a student says that some work takes, in English. A model can take the wrong number
// for it or come up with one, so LoadLens reads the lengths in a message as well.

/** The least and the most minutes that a length can mean, which differ in "two or three hours". */
export type SaidLength = { least: number; most: number };

const ONES = [
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const NUMBER_WORD = new RegExp(
  String.raw`\b(?:(${TENS.join("|")})(?:[ -](${ONES.slice(0, 9).join("|")}))?|(${ONES.join("|")}))\b`,
  "g",
);
const PARTS: Record<string, number> = { half: 0.5, quarter: 0.25 };

/** Hours or minutes, with what can stand between them and their number: "2 more hours". */
const UNIT = new RegExp(
  "(?: (?:additional|entire|extra|full|good|long|more|single|solid|straight|study|total|whole|work|or so|ish)|ish)*"
    + " ?(?<![a-z])(?:(h|hrs?|hours?)|m|mins?|minutes?)(?![a-z])",
  "g",
);
const NUMBER = String.raw`(?<![\d.])(\d*\.?\d+)`;
const AMOUNT = String.raw`${NUMBER}(?: ([hm])\b)?`;
const LENGTH = new RegExp(String.raw`${AMOUNT}(?:,?(?: (?:to|or|maybe|perhaps))+ ${AMOUNT})?`, "g");

function valueOf(_: string, tens?: string, ones?: string, small?: string) {
  return String((tens ? TENS.indexOf(tens) + 2 : 0) * 10 + ONES.indexOf(small ?? ones ?? "") + 1);
}

/** A message with its numbers in digits, and what it says of hours and minutes as "1.5 h" or "20 m". */
function inDigits(message: string) {
  const plusPart = (number: string, part: string) => Number(number) + PARTS[part];
  const plusMinutes = (hours: string, minutes: string) => Number(hours) + Number(minutes) / 60;
  return message.toLowerCase()
    // 1,440 minutes, 2,5 hours, 2½ hours, 1:30 hours
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(?:(\d)(?: and)? ?)?(?:½|1\/2)/g, (_, whole = "0") => `${whole}.5`)
    .replace(/(\d+):([0-5]\d)(?!\d)/g, (_, hours, minutes) => `${plusMinutes(hours, minutes)}`)
    // Three hours, a couple of hours, 2-3h
    .replace(NUMBER_WORD, valueOf)
    .replace(/\b(?:a )?couple(?: of)?\b/g, "2")
    .replace(/(\d ?[hm]?) ?[-–—/] ?(?=\d)/g, "$1 to ")
    .replace(/[\s–—-]+/g, " ")
    .replace(UNIT, (_, hours?: string) => hours ? " h" : " m")
    // Two and a half hours, half an hour, an hour, an hour and a half
    .replace(new RegExp(String.raw`${NUMBER} and a (half|quarter)\b`, "g"), (_, number, part) => `${plusPart(number, part)}`)
    .replace(/\b(?:(\d) |a )?(half|quarter)s?(?: an?| of an)? h\b/g, (_, count = 1, part) => `${count * PARTS[part]} h`)
    .replace(/\b(?:an?|another) h\b/g, "1 h")
    .replace(new RegExp(String.raw`(?:${NUMBER})? h and a (half|quarter)\b`, "g"), (_, hours = "1", part) => `${plusPart(hours, part)} h`)
    // 2 hours and 30 minutes, 2h30, between 2 and 3 hours
    .replace(/(\d+) h(?:(?:,? and|,)? ?(\d+) m\b| ?(\d\d)\b)/g, (_, hours, minutes, alone) => `${plusMinutes(hours, minutes ?? alone)} h`)
    .replace(new RegExp(String.raw`\bbetween (${AMOUNT}) and\b`, "g"), "$1 to");
}

/** Each length of time in a message, whatever it is about. A time of day is none, and neither is a count. */
export function lengthsIn(message: string): SaidLength[] {
  return [...inDigits(message).matchAll(LENGTH)].flatMap(([, first, firstUnit, second = first, secondUnit]) => {
    // In "2 to 3 hours" and in "an hour or two", one unit is that of both.
    const unit = firstUnit ?? secondUnit;
    if (!unit) return [];
    const minutes = [[first, firstUnit], [second, secondUnit]]
      .map(([number, own = unit]) => Math.round(Number(number) * (own === "h" ? 60 : 1)));
    return [{ least: Math.min(...minutes), most: Math.max(...minutes) }];
  });
}

/** Words with which a length is a difference: "an hour longer". */
const DIFFERENCE = /\b(?:add|additional|another|cut|decrease|extend|extra|fewer|increase|lengthen|less|longer|minus|more|plus|reduce|shorten|shorter)\b/i;
const TIMES: Record<string, number> = { double: 2, half: 0.5, halve: 0.5, triple: 3, twice: 2 };

/** What work of so many minutes becomes in a message such as "an hour longer", "twice as long" or "cut it in half". */
export function lengthsFrom(minutes: number, message: string): SaidLength[] {
  const differences = DIFFERENCE.test(message) ? lengthsIn(message) : [];
  const times = [...inDigits(message).matchAll(/(\d*\.?\d+) times\b|\b(double|half|halve|triple|twice)\b/g)]
    .map(([, number, word]) => Math.round(minutes * (word ? TIMES[word] : Number(number))));
  return [
    ...differences.flatMap(({ least, most }) => [
      { least: minutes + least, most: minutes + most },
      { least: minutes - most, most: minutes - least },
    ]),
    ...times.map((length) => ({ least: length, most: length })),
  ];
}

/** What a student says around the number that answers the question how long: "Not sure, maybe 3?" */
const AROUND_A_NUMBER = new Set((
  "a about all altogether and approximately around at be but do don't enough expect fine for go guess hm hmm i i'd i'll i'm idk "
  + "in is ish it it'll it's just know least less let's like make max maximum maybe me might more most my need no not now of oh ok "
  + "okay only or perhaps please prob probably roughly safe say should so sure take takes than that that's the then think this to "
  + "tops total um up well will with work would yeah yes"
).split(" "));

/**
 * What a message can mean that says a number and nothing else, as the answer to the question how
 * long: hours, and from a quarter hour on perhaps minutes.
 */
export function numberAlone(message: string): SaidLength[] {
  const words = inDigits(message.replaceAll("’", "'")).match(/\d*\.?\d+|[\p{L}']+/gu) ?? [];
  const [numbers, others] = [words.filter((word) => /\d/.test(word)), words.filter((word) => !/\d/.test(word))];
  if (numbers.length === 0 || !others.every((word) => AROUND_A_NUMBER.has(word))) return [];
  const [least, most] = [Math.min(...numbers.map(Number)), Math.max(...numbers.map(Number))];
  return [{ least: least * 60, most: most * 60 }, ...(least >= SLOT_MINUTES ? [{ least, most }] : [])];
}

/** Whether one of these lengths is this many minutes, up to the quarter hour that is the smallest step of a task. */
export function isSaid(minutes: number, lengths: readonly SaidLength[]) {
  return lengths.some(({ least, most }) => minutes >= least - SLOT_MINUTES && minutes <= most + SLOT_MINUTES);
}
