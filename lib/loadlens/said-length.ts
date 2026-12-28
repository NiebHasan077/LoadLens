import { SLOT_MINUTES } from "./scheduling-helpers.ts";

// How long a student says that some work takes, in English. A model can take the wrong number for
// it or come up with one, so LoadLens reads the lengths in a message as well. A model understands
// the words around them better, so LoadLens leaves out only what is clearly something else.

/** The least and the most minutes that a length can mean, which differ in "two or three hours". */
export type SaidLength = { least: number; most: number };

const oneOf = (words: string) => `(?:${words.trim().replace(/\s+/g, "|")})`;

const ONES = [
  "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const NUMBER_WORD = new RegExp(
  String.raw`\b(?:(${TENS.join("|")})(?:[ -](${ONES.slice(0, 9).join("|")}))?|(${ONES.join("|")}))\b`,
  "g",
);
const PARTS: Record<string, number> = { half: 0.5, quarter: 0.25, "½": 0.5, "¼": 0.25, "¾": 0.75 };

// Every step below works on numbers in digits, with " h" or " m" behind those that have a unit.
const NUMBER = String.raw`(?<![\d.])(\d*\.?\d+)`;
const AMOUNT = String.raw`${NUMBER}(?: ([hm])\b)?`;
const LENGTH = new RegExp(String.raw`${AMOUNT}(?:(?: (?:to|or|maybe|perhaps|possibly))+ ${AMOUNT})?`, "g");
const BLOCKS = oneOf("afternoons? blocks? chunks? days? evenings? mornings? nights? parts? pieces? sessions? sittings? slots?");

/** Hours or minutes, with what can stand between them and their number: "2 more hours". */
const UNIT = new RegExp(
  String.raw`((?: (?:or more|${oneOf(`
    actual additional clear concentrated consecutive continuous decent dedicated entire extra fewer focused full further good
    hard honest intense less little long more productive proper quality quick quiet real really serious short single solid
    straight study total uninterrupted very whole work working
  `)}))*) ?(?<![a-z'])(?:(h|hrs?|hours?)|m|mins?|minutes?)(?![a-z'])`,
  "g",
);

const LONGER = oneOf("add adding bump expand extend increase lengthen longer plus prolong raise stretch underestimated");
const SHORTER = oneOf("cut decrease drop lower minus overestimated reduce remove shave shorten shorter subtract trim");
const ABOUT = String.raw`(?: (?:a total of|about|around|at least|at most|just|maybe|only|probably|roughly|up to))*`;

function valueOf(_: string, tens?: string, ones?: string, small?: string) {
  return String((tens ? TENS.indexOf(tens) + 2 : 0) * 10 + ONES.indexOf(small ?? ones ?? "") + 1);
}

/** A message with its numbers in digits, and what it says of hours and minutes as "1.5 h" or "20 m". */
function inDigits(message: string) {
  const rounded = (number: number) => `${Math.round(number * 1_000) / 1_000}`;
  const plusPart = (number: string, part: string) => rounded(Number(number) + PARTS[part]);
  const plusMinutes = (hours: string, minutes: string) => rounded(Number(hours) + Number(minutes) / 60);
  const product = (_: string, count: string, number: string, unit: string) => `${rounded(Number(count) * Number(number))} ${unit}`;
  return message
    // The number of a course says nothing of its work, and no length has six digits.
    .replace(/\b(?!OK)[A-Z]{2,5}[ -]?\d{2,4}[A-Z]?\b(?! ?[HhMm])/g, "it")
    .replace(/\d{6,}/g, "it")
    .toLowerCase()
    .replaceAll("’", "'")
    // 1,440 minutes, 2,5 hours, 2½ hours, 1 3/4 hours, 3/4 of an hour, 1:30 hours
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d),(\d)/g, "$1.$2")
    .replace(/(?:(\d) ?)?([½¼¾])/g, (_, whole = "0", part) => plusPart(whole, part))
    .replace(/(?:(\d)(?: and)? )?(?<![\d/.])([1-3])\/([2-4])(?![\d/])(?= ?((?:of )?(?:an? )?(?:h|hr|hour)\b)?)/g, (all, whole, top, bottom, hour) =>
      top < bottom && (whole || hour || `${top}/${bottom}` === "1/2") ? rounded(Number(whole ?? 0) + top / bottom) : all)
    .replace(/(\d+):([0-5]\d)(?!\d)/g, (_, hours, minutes) => plusMinutes(hours, minutes))
    // Three hours, a couple of hours, 3+ or 3-ish hours, while "a long one" is no number
    .replace(/\b(an?|any|each|every|no|some|such|that|the|this|which)( [a-z]+)? ones?\b(?![ -](?:and|half|h|m))/g, "$1$2 it")
    .replace(NUMBER_WORD, valueOf)
    .replace(/\b(?:a )?couple(?: of)?\b/g, "2")
    .replace(/(?<=\d)(?: ?\+(?! ?\d)|[ -]?ish\b)| or so\b/g, "")
    // +1 hour, -30 min, while two lengths with a plus between them are parts of one
    .replace(/(?<=^|\s)([+−-])(?=\d)/g, (_, sign) => sign === "+" ? "plus " : "minus ")
    .replace(/ ?[&+] ?|(?<=\d[^.;:!?]{0,80})\bplus\b/g, " and ")
    // 2-3h, 2 hours - 3 hours
    .replace(/(\d(?: ?(?:h|hrs?|hours?|m|mins?|minutes?))?) ?[-–—/~] ?(?=\d)/g, "$1 to ")
    .replace(/ [-–]+ |—|\n/g, ", ")
    .replace(/\b(h|hrs?|m|mins?)\.(?= ?\d)/g, "$1")
    .replace(/[\s–-]+/g, " ")
    .replace(UNIT, (_, words: string, hours?: string) => {
      const difference = / (?:additional|extra|further|(?<!or )more)\b/.test(words) ? " more" : / (?:fewer|less)\b/.test(words) ? " less" : "";
      return `${hours ? " h" : " m"}${difference}`;
    })
    // Two and a half hours, half an hour, an hour
    .replace(new RegExp(String.raw`${NUMBER} and (?:a (half|quarter)\b|(half|quarter)(?= h\b| ?(?:$|[.,;:!?])))`, "g"), (_, number, part, bare) =>
      plusPart(number, part ?? bare))
    .replace(/\b(?:(\d) |a )?(half|quarter)s?(?: an?| of an?)? h\b/g, (_, count = 1, part) => `${count * PARTS[part]} h`)
    .replace(new RegExp(String.raw`${NUMBER} of an? h\b`, "g"), "$1 h")
    .replace(/\b(an?|another) h\b/g, (_, word) => word === "another" ? "1 h more" : "1 h")
    // An hour and a half, 2 hours and 30 minutes, 2h30
    .replace(new RegExp(String.raw`(?:${NUMBER})? h( more| less|) and (?:a )?(half|quarter)\b`, "g"), (_, hours = "1", difference, part) =>
      `${plusPart(hours, part)} h${difference}`)
    .replace(new RegExp(String.raw`${NUMBER} h( more| less|)(?:(?:,? and|,)? ?(\d{1,3}) m\b|(?: and)? ?([1-5]\d)\b(?! ?(?:[hm]\b|%)))`, "g"), (_, hours, difference, minutes, alone) =>
      `${plusMinutes(hours, minutes ?? alone)} h${difference}`)
    // 3 x 45 minutes, two 90-minute sessions, two sessions of 90 minutes
    .replace(new RegExp(String.raw`${NUMBER} ?(?:[x×*]|times) ?${NUMBER} ([hm])\b`, "g"), product)
    .replace(new RegExp(String.raw`${NUMBER} ${NUMBER} ([hm]) ${BLOCKS}\b`, "g"), product)
    .replace(new RegExp(String.raw`${NUMBER} ${BLOCKS} of ${NUMBER} ([hm])\b`, "g"), product)
    // Another two hours, between 2 and 3 hours, extend it from 2 to 3 hours
    .replace(new RegExp(String.raw`\b(?:another|(?:an )?(?:additional|extra|further)) (${AMOUNT}(?: (?:to|or) ${AMOUNT})?)(?!\.?\d| ?%)`, "g"), "$1 more")
    .replace(new RegExp(String.raw`\bbetween (${AMOUNT}) and\b`, "g"), "$1 to")
    .replace(new RegExp(String.raw`(\b(?:change|${LONGER}|${SHORTER})\b[^.,;:!?]*) from ${AMOUNT} to\b`, "g"), "$1 to")
    .replace(/,(?= (?:to|or|maybe|perhaps|possibly) )/g, "");
}

/** Where one statement ends and the next one begins. */
const STATEMENT_END = /[.,;:!?](?!\d)|\b(?:although|and|because|but|since|so(?! far)|then|though|which|while)\b/;

/** What tells of work that is over, while work that "can be done in" three hours is not. */
const DONE = new RegExp(String.raw`\b(?:so far|spent|studied|did(?! (?:mean|say|tell))|worked(?! out)|wrote`
  + String.raw`|(?<!\b(?:be|get|gets|it) )(?:completed|done|finished)(?! (?:after|by|in|within)\b))\b`);

/** A length that is no length of the work: of its blocks, for each day or chapter, or one that the student takes back. */
const OF_SOMETHING_ELSE = {
  before: new RegExp(String.raw`\b(?:${BLOCKS} of${ABOUT}|(?:not|instead of|rather than)(?: the)?) $`),
  after: new RegExp(String.raw`^(?:\/| (?:an?|apiece|at a time|daily|each|every|per|${BLOCKS})\b)`),
};

/** What stands before a number that is a time of day, a date, or a part of a name. */
const NAMES_A_NUMBER = new RegExp(String.raw`(?:#|\b(?:(?<!\b(?:count|plan|planning) )on|${oneOf(`
  after at before beginning begins? by due from no since starting starts? till until
  chapters? days? exams? exercises? homework hw items? labs? lectures? levels? modules? numbers? options? pages? papers? parts?
  problems? projects? questions? quiz quizzes sections? steps? tests? units? versions? weeks?
  jan(?:uary)? feb(?:ruary)? mar(?:ch)? apr(?:il)? may june? july? aug(?:ust)? sept?(?:ember)? oct(?:ober)? nov(?:ember)? dec(?:ember)?
  mon(?:day)? tue(?:s|sday)? wed(?:nesday)? thu(?:rs?|rsday)? fri(?:day)? sat(?:urday)? sun(?:day)?
`)}) )$`);

/** How a sentence goes on after a number of hours. After any other number comes what it counts. */
const GOES_ON = new RegExp(String.raw`^(?:$| ?["'()]| (?!daily|early|weekly)[a-z]+ly\b| of (?!it|my|the|them|these|those|\d)| ${oneOf(`
  after again all alone also altogether as assuming at be because before beginning by can considering could counting depending do does
  feels? fits? for from given i i'd i'll i'm i've if in including instead is it it'd it'll it's just like looks? max maximum may maybe might
  minimum no not now ok okay on only or overall perhaps please pls plz right seems should sorry sounds spread starting thank thanks thx
  split that that's this to today tomorrow tonight too tops total unless until was we when will with within without works? would yeah yes you
  haha ig idk imo lol ngl tbh
`)}\b)`);

/** Where a number is the length of a task, though nobody has asked for it: "set it to 3", "it takes about 3". */
const STANDS_FOR_LENGTH = new RegExp(String.raw`\b(?:(?:adjust|change|correct|give|make|set|update|${LONGER}|${SHORTER})\b.* (?:it|to)`
  + String.raw`|(?:needs?|takes?|took)(?: me)?${ABOUT}) $`);

type Change = "more" | "less" | "either";

/** What says that a length is a difference to the one so far, in "shorten it by an hour" as in "shorten it. An hour". */
const SAYS_MORE = new RegExp(String.raw`\b(?:${LONGER}|too short)\b`);
const SAYS_LESS = new RegExp(String.raw`\b(?:${SHORTER}|too long)\b`);
const IS_WHOLE = new RegExp(String.raw`\b(?:like|of|than|to)${ABOUT} $`);
const IS_DIFFERENCE = new RegExp(String.raw`\bby${ABOUT} $`);

/** Whether a length is a difference to the one so far, as the words beside it say. */
function changeOf(before: string, after: string): Change | null {
  if (/^ (?:longer|more|extra|on top|too short)\b/.test(after)) return "more";
  if (/^ (?:shorter|less|fewer|off|too long|too much)\b/.test(after)) return "less";
  if (IS_WHOLE.test(before)) return null;
  if (SAYS_MORE.test(before)) return "more";
  if (SAYS_LESS.test(before)) return "less";
  return IS_DIFFERENCE.test(before) ? "either" : null;
}

/** The words that can say what a number is. They are close to it, so a message with hundreds of numbers is read quickly too. */
function wordsAround(statement: string, start: number, end: number) {
  return { before: statement.slice(Math.max(0, start - 80), start), after: statement.slice(end, end + 80) };
}

/** A length in a message with its readings, which are two for "90", and what it changes of the length so far, if anything. */
type Named = { change: Change | null; readings: SaidLength[] };

function lengthsOf(statement: string, isAnswer: boolean, hasUnit: boolean): Named[] {
  return [...statement.matchAll(LENGTH)].flatMap(({ 0: { length }, 1: first, 2: firstUnit, 3: second = first, 4: secondUnit, index }) => {
    const { before, after } = wordsAround(statement, index, index + length);
    const change = changeOf(before, after);
    if (OF_SOMETHING_ELSE.before.test(before) || OF_SOMETHING_ELSE.after.test(after)) return [];
    // Who has an hour less for some work does not say how long it takes.
    if (change && / (?:have|got)(?! to)\b/.test(before) && / for\b/.test(after)) return [];
    // In "2 to 3 hours" and in "an hour or two", one unit is that of both.
    const unit = firstUnit ?? secondUnit;
    const inMinutes = (perUnit: (own?: string) => number) => {
      const minutes = [[first, firstUnit], [second, secondUnit]].map(([number, own]) => Math.round(Number(number) * perUnit(own ?? unit)));
      return { least: Math.min(...minutes), most: Math.max(...minutes) };
    };
    if (unit) return [{ change, readings: [inMinutes((own) => own === "h" ? 60 : 1)] }];
    const rest = after.replace(/^ (?:extra|fewer|less|longer|more|shorter)\b/, "");
    const isAlone = !NAMES_A_NUMBER.test(before) && GOES_ON.test(rest);
    if (!isAlone || !(isAnswer || STANDS_FOR_LENGTH.test(before) || (hasUnit && /^ (?:for|of|on|to)\b/.test(after)))) return [];
    const [asHours, asMinutes] = [inMinutes(() => 60), inMinutes(() => 1)];
    return [{ change, readings: asMinutes.least >= SLOT_MINUTES ? [asHours, asMinutes] : [asHours] }];
  });
}

/** How many times its length so far some work takes, by "twice as long", "cut it in half" or "50% more". */
function timesIn(statement: string) {
  const TIMES: Record<string, number> = { double: 2, half: 0.5, halve: 0.5, triple: 3, twice: 2 };
  return [...statement.matchAll(/(\d*\.?\d+) times\b(?! an?\b)|\b(double|half|halve|triple|twice)\b(?! an?\b)|(\d+) ?(?:%|percent\b|per cent\b)/g)]
    .flatMap(({ 0: { length }, 1: count, 2: word, 3: percent, index }) => {
      const part = percent ? Number(percent) / 100 : word === "half" ? 0.5 : null;
      if (part === null) return [count ? Number(count) : TIMES[word]];
      const { before, after } = wordsAround(statement, index, index + length);
      switch (changeOf(before, after)) {
        case "more": return [1 + part];
        case "less": return [1 - part];
        case "either": return [1 + part, 1 - part];
        case null: return [part];
      }
    });
}

const FOR_EACH = new RegExp(String.raw`${NUMBER} ([hm])(?:\/| (?:an?|apiece|each|every|per)\b)`, "g");
const COUNT = new RegExp(String.raw`${NUMBER} (?![hm]\b)[a-z]`, "g");

/** What several parts take together: "3 chapters, 2 hours each", "3 minutes per page, 40 pages". */
function productsIn(text: string) {
  const counts = [...text.matchAll(COUNT)].map(([, count]) => Number(count));
  return [...text.matchAll(FOR_EACH)].flatMap(([, number, unit]) =>
    counts.map((count) => count * Number(number) * (unit === "h" ? 60 : 1)));
}

/**
 * The lengths that some work can have by what a message says of it. In the answer to the question how
 * long, a number counts without a unit. With the length `soFar`, "an hour more" is one beside it, unless
 * that length is unknown. Without one, the hour is all that the student has said.
 */
export function lengthsIn(
  message: string,
  { isAnswer = false, soFar }: { isAnswer?: boolean; soFar?: number | "unknown" } = {},
): SaidLength[] {
  const text = inDigits(message);
  const statements = text.split(STATEMENT_END).map((statement) => ` ${statement.trim()}`).filter((statement) => !DONE.test(statement));
  const hasUnit = / [hm]\b/.test(text);
  const named = statements.map((statement) => lengthsOf(statement, isAnswer, hasUnit));
  // In "It takes more time. About an hour." the hour can be the difference too.
  const looseChanges = statements.flatMap((statement, index): Change[] => named[index].length > 0 ? []
    : SAYS_MORE.test(statement) || / more\b/.test(statement) ? ["more"]
    : SAYS_LESS.test(statement) || / less\b/.test(statement) ? ["less"] : []);

  const beside = ({ least, most }: SaidLength, change: Change): SaidLength[] => typeof soFar !== "number" ? [] : [
    ...(change === "less" ? [] : [{ least: soFar + least, most: soFar + most }]),
    ...(change === "more" ? [] : [{ least: soFar - most, most: soFar - least }]),
  ];
  const whole = (minutes: number): SaidLength => ({ least: minutes, most: minutes });
  const all = named.flat();
  const parts = all.flatMap(({ change, readings }) => change ? [] : readings.slice(-1));
  const add = (side: keyof SaidLength) => parts.reduce((total, part) => total + part[side], 0);
  return [
    ...all.flatMap(({ change, readings }) => readings.flatMap((reading) => {
      if (soFar === undefined) return [reading];
      return change ? beside(reading, change) : [reading, ...looseChanges.flatMap((loose) => beside(reading, loose))];
    })),
    ...(parts.length > 1 ? [{ least: add("least"), most: add("most") }] : []),
    ...productsIn(statements.join()).map(whole),
    ...(typeof soFar === "number" ? statements.flatMap(timesIn).map((times) => whole(soFar * times)) : []),
  ].filter(({ most }) => most > 0);
}

/** Whether one of these lengths is this many minutes, up to the quarter hour that is the smallest step of a task. */
export function isSaid(minutes: number, lengths: readonly SaidLength[]) {
  return lengths.some(({ least, most }) => minutes >= least - SLOT_MINUTES && minutes <= most + SLOT_MINUTES);
}
