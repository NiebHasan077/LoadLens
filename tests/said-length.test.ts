import assert from "node:assert/strict";
import test from "node:test";
import { isSaid, lengthsIn, type SaidLength } from "../lib/loadlens/said-length.ts";

// The student says in their own words how long some work takes, and a model turns that into
// minutes. LoadLens reads the lengths as well, so that no other number gets into a proposal.

const minutes = (lengths: SaidLength[]) => lengths.map(({ least, most }) => least === most ? least : [least, most]);
/** What a message means as the answer to the question how long. */
const asAnswer = (text: string) => minutes(lengthsIn(text, { isAnswer: true }));
/** What it means for work that takes two hours so far. */
const from120 = (text: string) => minutes(lengthsIn(text, { soFar: 120 }));

test("a length of time is read in digits, in words and in parts of an hour", () => {
  for (const [text, expected] of [
    ["3h", 180],
    ["It takes 3 hours.", 180],
    ["2 HRS", 120],
    ["about 180 min", 180],
    ["90 minutes", 90],
    ["45m", 45],
    ["1.5 hrs", 90],
    ["2,5 hours", 150],
    ["1,440 minutes", 1_440],
    ["three hours", 180],
    ["Fourteen hours", 840],
    ["twenty-five minutes", 25],
    ["a two-hour job", 120],
    ["a one-hour job", 60],
    ["an hour", 60],
    ["another hour", 60],
    ["half an hour", 30],
    ["a half hour", 30],
    ["a good half-hour", 30],
    ["½ hour", 30],
    ["2½ hours", 150],
    ["1¾ hours", 105],
    ["2 1/2 hours", 150],
    ["1 1/4 hours", 75],
    ["3/4 hour", 45],
    ["3/4 of an hour", 45],
    ["an hour and a half", 90],
    ["an hour and half", 90],
    ["2 hours and a half", 150],
    ["2 hours and half", 150],
    ["two and a half hours", 150],
    ["two and half hours", 150],
    ["one and half hour", 90],
    ["a one-and-a-half-hour job", 90],
    ["three quarters of an hour", 45],
    ["a quarter of an hour", 15],
    ["an hour and a quarter", 75],
    ["2h30", 150],
    ["2h 30m", 150],
    ["1h30min", 90],
    ["2 hours and 30 minutes", 150],
    ["1 hour & 30 minutes", 90],
    ["1 hour + 30 min", 90],
    ["1 hr. 30 min.", 90],
    ["1 hour, 15 min", 75],
    ["an hour 45", 105],
    ["an hour and 45", 105],
    ["an hour and twenty", 80],
    ["1:30h", 90],
    ["hour and a half", 90],
    ["1 and 1/2 hours", 90],
    ["a couple of hours", 120],
    ["a couple more hours", 120],
    // Words can stand between the number and the hours.
    ["two solid hours", 120],
    ["3 focused hours", 180],
    ["3 really productive hours", 180],
    ["2 more hours", 120],
    ["2 or so hours", 120],
    ["2 or more hours", 120],
    ["3+ hours", 180],
    ["3-ish hours", 180],
    ["a whole hour", 60],
    ["more than 3 hours", 180],
    ["It's more like 3 hours.", 180],
    // Its parts add up.
    ["3 x 45 min", 135],
    ["two sessions of 90 minutes", 180],
    ["two 90-minute sessions", 180],
  ] as const) assert.deepEqual(minutes(lengthsIn(text)), [expected], text);
});

test("a length can lie between two numbers", () => {
  for (const [text, ...expected] of [
    ["2 to 3 hours", 120, 180],
    ["2-3h", 120, 180],
    ["2~3 hours", 120, 180],
    ["2h-3h", 120, 180],
    ["2 hours - 3 hours", 120, 180],
    ["6/7 hours", 360, 420],
    ["3/4 hours", 180, 240],
    ["two or three hours", 120, 180],
    ["about two, maybe three hours", 120, 180],
    ["between 2 and 3 hours", 120, 180],
    ["an hour or two", 60, 120],
    ["2 hours, maybe 3", 120, 180],
    ["30 to 45 minutes", 30, 45],
    ["half an hour to an hour", 30, 60],
    ["45 minutes to 1.5 hours", 45, 90],
    // A name before the length can end in a number.
    ["Homework 3 - 2 hours", 120, 180],
  ] as const) assert.deepEqual(minutes(lengthsIn(text)), [expected], text);
});

test("the lengths of its parts are named one by one, and work can take them together", () => {
  assert.deepEqual(minutes(lengthsIn("2 hours of reading and 1 hour of writing")), [120, 60, 180]);
  // The unit of the first number is that of the second.
  assert.deepEqual(minutes(lengthsIn("2 hours for the data, 1 for the text")), [120, 60, 180]);
  assert.deepEqual(minutes(lengthsIn("1 to 2 hours of reading, then 30 minutes of writing")), [[60, 120], 30, [90, 150]]);
  assert.deepEqual(asAnswer("2 for the data and 1 for the text"), [120, 60, 180]);
  assert.deepEqual(minutes(lengthsIn("30 minutes to outline, 90 to write")), [30, 5_400, 90, 120]);
  assert.deepEqual(minutes(lengthsIn("2 hours for the draft plus 1 for the edits", { soFar: 240 })), [120, 60, 180]);
  // So much for each part, and so many parts.
  for (const [text, expected] of [
    ["two sessions, 90 minutes each", 180],
    ["3 chapters, 2 hours each", 360],
    ["an hour per chapter, and there are 3 chapters", 180],
    ["40 pages at 3 minutes per page", 120],
    ["2 hours a day for 3 days", 360],
    ["2 evenings of 90 minutes", 180],
  ] as const) {
    assert.deepEqual(minutes(lengthsIn(text)), [expected], text);
    assert.deepEqual(from120(text), [expected], text);
  }
  assert.deepEqual(minutes(lengthsIn("I did 2 chapters, an hour each.")), []);
});

test("a time of day, a count, a name and the length of a block are no lengths of the work", () => {
  for (const text of [
    "Plan it, starting Tuesday at 9 AM.",
    "not before 8 a.m.",
    "from 9 to 5",
    "at 15:30",
    "Plan it for the 24th.",
    "It has 3 chapters and 1,500 words.",
    "2 days before the deadline",
    "after my office hours",
    "It is a 3 credit hour class.",
    "Give me a minute.",
    "in my BIO 101 class",
    "How long will it take?",
    "in blocks of at least 45 minutes",
    "an hour a day until Friday",
    "30 minutes per chapter",
    "",
  ]) assert.deepEqual(lengthsIn(text), [], text);
  assert.deepEqual(minutes(lengthsIn("3 chapters, about 2 hours, in blocks of 45 minutes, from 9 AM")), [120]);
  assert.deepEqual(minutes(lengthsIn("It takes 3 hours, not 2 hours.")), [180]);
  assert.deepEqual(minutes(lengthsIn("3 hours instead of 2")), [180]);
});

test("what the student has done already is no length of the work", () => {
  for (const text of [
    "I did only an hour of it yesterday.",
    "I've already done 2 hours.",
    "I spent three hours on it.",
    "I worked 90 minutes on it last night.",
    "2 hours of it are done.",
    "It took me 2 hours so far.",
  ]) {
    assert.deepEqual(lengthsIn(text), [], text);
    assert.deepEqual(lengthsIn(text, { soFar: 120 }), [], text);
  }
  for (const text of ["I only did half of it.", "Half of it is done.", "I have finished half of it."]) assert.deepEqual(from120(text), [], text);
  assert.deepEqual(minutes(lengthsIn("I did an hour already, and I need two more hours.")), [120]);
  for (const text of ["It can be done in 3 hours.", "I need 3 hours to get it done.", "I'd be finished in 3 hours.", "I'm usually done after 3 hours.", "I did say 3 hours."]) {
    assert.deepEqual(minutes(lengthsIn(text)), [180], text);
  }
});

test("in the answer to how long, a number means hours, and from a quarter hour on perhaps minutes", () => {
  for (const [text, ...expected] of [
    ["3", 180],
    ["Three.", 180],
    ["Maybe two", 120],
    ["I think 2.5", 150],
    ["two and a half", 150],
    ["two and half", 150],
    ["let's say 4, to be safe", 240],
    // As a phone writes it.
    ["I’d say 3", 180],
    ["It should take me about 5", 300],
    ["Not sure, maybe 3?", 180],
    ["3 or 4", [180, 240]],
    ["3 or 4 depending on the data", [180, 240]],
    ["2-3", [120, 180]],
    ["1:30", 90],
    ["1,5", 90],
    ["3ish, I guess", 180],
    ["3+", 180],
    ["90", 5_400, 90],
    // They thank, or say more about it.
    ["3, thanks", 180],
    ["3 pls", 180],
    ["Sorry, 3", 180],
    ["yep, 3", 180],
    ["My estimate is 3", 180],
    ["Put 3", 180],
    ["Hopefully 3", 180],
    ["3 sounds right", 180],
    ["The lab: 3", 180],
    ["3, starting Tuesday", 180],
    ["3, starting at 2 PM on 12/22", 180],
    ["3, but not before Wednesday", 180],
    ["3, by the 24th", 180],
    ["3, in one piece", 180],
    ["3 on campus", 180],
    ["3 and split it", 180],
    ["3. Make it a should-do.", 180],
    ["4, it's a long one", 240],
    ["a full day, so 8", 480],
    ["2 more", 120],
    ["3 split into two parts", 180],
    ["3 lol", 180],
    ["OK 3", 180],
    ["I'm planning on 3", 180],
    ["3 like last time", 180],
    ["3 just like the last one", 180],
  ] as const) assert.deepEqual(asAnswer(text), expected, text);
  for (const text of [
    "It is due on Friday at 3, right?",
    "No one told me.",
    "It is for BIO 101.",
    "I have 2 other deadlines first.",
    "2 days",
    "one sec",
    "Not half as long as last time",
    "Section 2 is done already",
    "Not before 3",
    "No idea",
    "3 PM",
    "2 of them are easy",
    "3 per chapter",
    "",
  ]) assert.deepEqual(asAnswer(text), [], text);
  // Without the question a number alone says nothing, unless it stands where the length does.
  for (const text of ["3", "Move it to 3.", "Plan 3 for it."]) assert.deepEqual(lengthsIn(text), [], text);
  for (const text of ["Set it to 3.", "Make it 3.", "Shorten the essay to 3.", "It takes about 3.", "It needs 3, not 2."]) {
    assert.deepEqual(minutes(lengthsIn(text)), [180], text);
  }
  assert.deepEqual(minutes(lengthsIn("Shorten it to 45.")), [2_700, 45]);
  assert.deepEqual(lengthsIn("Set it to 3 PM."), []);
});

test("an hour more or less is the difference to the length so far, and never the whole length", () => {
  for (const [text, ...expected] of [
    ["an hour longer", 180],
    ["I need an hour more for it.", 180],
    ["Give it an extra hour.", 180],
    ["I need another two hours for it.", 240],
    ["I need 2 more hours for it.", 240],
    ["an hour or two more", [180, 240]],
    ["It takes an hour more than I thought.", 180],
    ["Add 30 to 45 minutes.", [150, 165]],
    ["Add an hour and a half to it.", 210],
    ["Another hour would help.", 180],
    ["I need another hour and 30 minutes.", 210],
    ["I need 90 fewer minutes for it.", 30],
    ["Add another hour and a half.", 210],
    ["Give it an extra 2h 30m.", 270],
    ["+1 hour", 180],
    ["-30 min", 90],
    ["I underestimated it by an hour.", 180],
    ["I overestimated it by an hour.", 60],
    ["Bump it up by an hour.", 180],
    ["Raise it by 30 minutes.", 150],
    ["Make it longer by about an hour.", 180],
    ["It is 30 minutes too short.", 150],
    ["half an hour less", 90],
    ["An hour less is enough.", 60],
    ["Shorten it by 30 minutes.", 90],
    ["Take an hour off.", 60],
    ["Cut half an hour from it.", 90],
    ["It is 30 minutes too long.", 90],
    ["Change it by half an hour.", 150, 90],
    ["Make it twice as long.", 240],
    ["Double it.", 240],
    ["Cut it in half.", 60],
    ["Half as long is enough.", 60],
    ["It takes three times as long.", 360],
    ["It needs 50% more time.", 180],
    ["It takes 25 percent less.", 90],
    ["Reduce it by 50%.", 60],
    // These name the whole length.
    ["Make it three hours.", 180],
    ["Cut it to an hour.", 60],
    ["Extend it from 2 to 3 hours.", 180],
    ["It takes 3 or more hours.", 180],
    ["It takes more than 3 hours.", 180],
    ["It takes less than 3 hours.", 180],
    ["It takes 3 hours, an hour more than I thought.", 180, 180],
    ["half an hour", 30],
    ["It takes longer.", ...[]],
    // An hour less than an hour is no length.
    ["2 hours less", ...[]],
    // They have less time for it, which says nothing of how long it takes.
    ["I have an hour less for it because of my shift.", ...[]],
  ] as const) assert.deepEqual(from120(text), expected, text);
  // Only a reader can tell whether these three hours are all of it.
  assert.deepEqual(from120("I need more time. About three hours."), [180, 300]);
  assert.deepEqual(from120("It is shorter: half an hour."), [30, 90]);
});

test("what was more or less once is in the length by now", () => {
  const settled = (text: string) => minutes(lengthsIn(text, { soFar: "unknown" }));
  assert.deepEqual(settled("I need an hour more."), []);
  assert.deepEqual(settled("Make it twice as long."), []);
  assert.deepEqual(settled("It takes three hours."), [180]);
});

test("a number of minutes is what the student said up to the quarter hours that a task takes", () => {
  const said = (text: string, ...minutes: number[]) => minutes.map((number) => isSaid(number, lengthsIn(text)));
  assert.deepEqual(said("100 minutes", 90, 105, 120), [true, true, false]);
  // "A bit more than an hour" may be the next quarter hour.
  assert.deepEqual(said("three hours", 150, 165, 180, 195, 210, 300), [false, true, true, true, false, false]);
  assert.deepEqual(said("2 to 3 hours", 90, 120, 150, 180, 600), [false, true, true, true, false]);
  assert.deepEqual(said("Plan it.", 60), [false]);
});
