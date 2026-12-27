import assert from "node:assert/strict";
import test from "node:test";
import { isSaid, lengthsFrom, lengthsIn, numberAlone, type SaidLength } from "../lib/loadlens/said-length.ts";

// The student says in their own words how long some work takes, and a model turns that into
// minutes. LoadLens reads the lengths as well, so that no other number gets into a proposal.

const minutes = (lengths: SaidLength[]) => lengths.map(({ least, most }) => least === most ? least : [least, most]);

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
    ["an hour", 60],
    ["another hour", 60],
    ["half an hour", 30],
    ["a half hour", 30],
    ["a good half-hour", 30],
    ["½ hour", 30],
    ["2½ hours", 150],
    ["2 1/2 hours", 150],
    ["an hour and a half", 90],
    ["2 hours and a half", 150],
    ["two and a half hours", 150],
    ["a one-and-a-half-hour job", 90],
    ["three quarters of an hour", 45],
    ["a quarter of an hour", 15],
    ["an hour and a quarter", 75],
    ["2h30", 150],
    ["2h 30m", 150],
    ["2 hours and 30 minutes", 150],
    ["1 hour, 15 min", 75],
    ["an hour 45", 105],
    ["1:30h", 90],
    ["hour and a half", 90],
    ["1 and 1/2 hours", 90],
    ["a couple of hours", 120],
    ["a couple more hours", 120],
    // Words can stand between the number and the hours.
    ["two solid hours", 120],
    ["2 more hours", 120],
    ["2 or so hours", 120],
    ["3-ish hours", 180],
    ["a whole hour", 60],
  ] as const) assert.deepEqual(minutes(lengthsIn(text)), [expected], text);
});

test("a length can lie between two numbers", () => {
  for (const [text, ...expected] of [
    ["2 to 3 hours", 120, 180],
    ["2-3h", 120, 180],
    ["2h-3h", 120, 180],
    ["6/7 hours", 360, 420],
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

test("a time of day, a count and a name are no lengths", () => {
  for (const text of [
    "Plan it, starting Tuesday at 9 AM.",
    "not before 8 a.m.",
    "from 9 to 5",
    "at 15:30",
    "Plan it for the 24th.",
    "It has 3 chapters and 1,500 words.",
    "2 days before the deadline",
    "after my office hours",
    "Give me a minute.",
    "in my BIO 101 class",
    "How long will it take?",
    "",
  ]) assert.deepEqual(lengthsIn(text), [], text);
  // Each length in a message counts, whatever it is about.
  assert.deepEqual(minutes(lengthsIn("3 chapters, about 2 hours, in blocks of 45 minutes, from 9 AM")), [120, 45]);
});

test("a number that says it alone means hours, and from a quarter hour on perhaps minutes", () => {
  for (const [text, ...expected] of [
    ["3", 180],
    ["Three.", 180],
    ["Maybe two", 120],
    ["I think 2.5", 150],
    ["two and a half", 150],
    ["let's say 4, to be safe", 240],
    // As a phone writes it.
    ["I’d say 3", 180],
    ["It should take me about 5", 300],
    ["Not sure, maybe 3?", 180],
    ["3 or 4", [180, 240]],
    ["2-3", [120, 180]],
    ["1:30", 90],
    ["3ish, I guess", 180],
    ["90", 5_400, 90],
  ] as const) assert.deepEqual(minutes(numberAlone(text)), expected, text);
  for (const text of [
    "It is due on Friday at 3, right?",
    "No one told me.",
    "It is for BIO 101.",
    "I have 2 other deadlines first.",
    "2 days",
    "one sec",
    "Not half as long as last time",
    "Section 2 is done already",
    "No idea",
    "3 PM",
    "",
  ]) assert.deepEqual(numberAlone(text), [], text);
});

test("a length can be said beside the one so far", () => {
  for (const [text, ...expected] of [
    ["an hour longer", 180, 60],
    ["I need 2 more hours for it.", 240, 0],
    ["Add 30 to 45 minutes.", [150, 165], [75, 90]],
    ["half an hour less", 150, 90],
    ["Make it twice as long.", 240],
    ["Cut it in half.", 60],
    ["It takes three times as long.", 360],
    // These name the whole length.
    ["Make it three hours."],
    ["half an hour"],
    ["It takes longer."],
  ] as const) assert.deepEqual(minutes(lengthsFrom(120, text)), expected, text);
});

test("a number of minutes is what the student said up to the quarter hours that a task takes", () => {
  const said = (text: string, ...minutes: number[]) => minutes.map((number) => isSaid(number, lengthsIn(text)));
  assert.deepEqual(said("100 minutes", 90, 105, 120), [true, true, false]);
  // "A bit more than an hour" may be the next quarter hour.
  assert.deepEqual(said("three hours", 150, 165, 180, 195, 210, 300), [false, true, true, true, false, false]);
  assert.deepEqual(said("2 to 3 hours", 90, 120, 150, 180, 600), [false, true, true, true, false]);
  assert.deepEqual(said("Plan it.", 60), [false]);
});
