import assert from "node:assert/strict";
import test from "node:test";
import type { PlannableWish, Wish } from "../lib/loadlens/types.ts";
import {
  LONGEST_WISHES,
  minutesAgainst,
  onLocalClock,
  parsePlanWishes,
  readWishes,
  wishReading,
} from "../lib/loadlens/wishes.ts";
import { at, FRIDAY, MONDAY, SATURDAY, SUNDAY, THURSDAY, task } from "./helpers/december-week.ts";

const CHICAGO = "America/Chicago";

/** Work on the clock in Chicago, as "essay" unless a test names another task. */
function work(...blocks: Array<[date: string, from: string, to: string, taskId?: string]>) {
  return onLocalClock(blocks.map(([date, from, to, taskId = "essay"]) =>
    ({ taskId, startAt: at(date, from), endAt: at(date, to) })), CHICAGO);
}

const words = "as I like it";

test("a light day has room for an hour of work, and a free day for none", () => {
  const friday = work([FRIDAY, "09:00", "10:00"], [FRIDAY, "14:00", "14:45"], [THURSDAY, "09:00", "12:00"]);
  assert.equal(minutesAgainst({ words, kind: "light-day", dates: [FRIDAY] }, friday), 45);
  assert.equal(minutesAgainst({ words, kind: "free-day", dates: [FRIDAY] }, friday), 105);
  assert.equal(minutesAgainst({ words, kind: "light-day", dates: [SATURDAY] }, friday), 0);

  // Each day has its own hour, and what one leaves of it does not help another.
  const both: Wish = { words, kind: "light-day", dates: [THURSDAY, FRIDAY] };
  assert.equal(minutesAgainst(both, friday), 120 + 45);
  assert.equal(minutesAgainst(both, work([THURSDAY, "09:00", "11:00"])), 60);
  assert.equal(minutesAgainst({ words, kind: "light-day", dates: null }, friday), 120 + 45);
  assert.equal(minutesAgainst({ words, kind: "free-day", dates: null }, friday), 180 + 105);
});

test("a wish about the time counts only the minutes on the wrong side of it", () => {
  const evening = work([FRIDAY, "19:15", "20:30"], [SATURDAY, "20:00", "21:00"]);
  assert.equal(minutesAgainst({ words, kind: "not-after", dates: null, time: "20:00" }, evening), 30 + 60);
  assert.equal(minutesAgainst({ words, kind: "not-after", dates: [FRIDAY], time: "20:00" }, evening), 30);
  assert.equal(minutesAgainst({ words, kind: "not-after", dates: null, time: "21:00" }, evening), 0);

  const morning = work([MONDAY, "08:00", "09:30"], [MONDAY, "10:00", "11:00"]);
  assert.equal(minutesAgainst({ words, kind: "not-before", dates: null, time: "09:00" }, morning), 60);
  assert.equal(minutesAgainst({ words, kind: "not-before", dates: [SUNDAY], time: "09:00" }, morning), 0);
  assert.equal(minutesAgainst({ words, kind: "not-before", dates: null, time: "08:00" }, morning), 0);
});

test("no work after midnight means the end of the day", () => {
  const late: Wish = { words, kind: "not-after", dates: null, time: "00:00" };
  assert.equal(minutesAgainst(late, work([FRIDAY, "20:00", "22:00"])), 0);
});

test("a time of day for a task counts only that task's minutes outside it", () => {
  const blocks = work(
    [MONDAY, "11:30", "12:30"],
    [MONDAY, "16:30", "17:30"],
    [MONDAY, "08:00", "09:00", "reading"],
  );
  const essayIn = (partOfDay: "morning" | "afternoon" | "evening"): Wish =>
    ({ words, kind: "task-time", taskId: "essay", partOfDay });
  assert.equal(minutesAgainst(essayIn("morning"), blocks), 30 + 60);
  assert.equal(minutesAgainst(essayIn("afternoon"), blocks), 30 + 30);
  assert.equal(minutesAgainst(essayIn("evening"), blocks), 60 + 30);
});

test("a wish that LoadLens cannot plan for has nothing against it", () => {
  assert.equal(minutesAgainst({ words, kind: "other" }, work([MONDAY, "08:00", "22:00"])), 0);
});

test("the clock is the student's own, whatever zone the times are written in", () => {
  // 02:30 UTC on Saturday is 8:30 PM on Friday in Chicago.
  const [block] = onLocalClock([
    { taskId: "essay", startAt: "2026-12-26T02:30:00.000Z", endAt: "2026-12-26T03:30:00.000Z" },
  ], CHICAGO);
  assert.deepEqual(block, { taskId: "essay", date: FRIDAY, from: 20 * 60 + 30, to: 21 * 60 + 30 });
});

type Entry = Parameters<typeof readWishes>[0][number];

/** An entry of the model's answer, with null wherever a test says nothing. */
function entry(kind: Entry["kind"], fields: Partial<Entry> = {}): Entry {
  return { words: "Friday light", kind, dates: null, time: null, taskId: null, partOfDay: null, ...fields };
}

const WEEK = {
  inWords: "Keep Friday light, no work after 8 PM,\nand the essay in the MORNING! Finish it by Thursday.",
  dates: [THURSDAY, FRIDAY, SATURDAY, SUNDAY],
  taskIds: ["essay", "reading"],
};

test("each kind of wish is read with the fields that it needs, and the others are left out", () => {
  const read = readWishes([
    entry("light-day", { dates: [FRIDAY], time: "10:00" }),
    entry("free-day", { words: "Friday", dates: [FRIDAY, SATURDAY] }),
    entry("not-after", { words: "no work after 8 PM", time: "20:00" }),
    entry("not-before", { words: "no work", time: "09:30", dates: [SUNDAY] }),
    entry("task-time", { words: "the essay in the morning", taskId: "essay", partOfDay: "morning", dates: [FRIDAY] }),
    entry("other", { words: "Finish it by Thursday", time: "08:00" }),
  ], WEEK);
  assert.deepEqual(read, [
    { words: "Friday light", kind: "light-day", dates: [FRIDAY] },
    { words: "Friday", kind: "free-day", dates: [FRIDAY, SATURDAY] },
    { words: "no work after 8 PM", kind: "not-after", dates: null, time: "20:00" },
    { words: "no work", kind: "not-before", dates: [SUNDAY], time: "09:30" },
    { words: "the essay in the morning", kind: "task-time", taskId: "essay", partOfDay: "morning" },
    { words: "Finish it by Thursday", kind: "other" },
  ]);
  assert.deepEqual(readWishes([], WEEK), []);
});

test("a reading that the student's words or the week do not bear out is refused, with what to change", () => {
  const cases: Array<[Entry, RegExp]> = [
    [entry("light-day", { words: "Monday light", dates: [FRIDAY] }), /wishes\[0\]\.words .* not in wishes\.inWords/],
    [entry("light-day", { words: " , ", dates: [FRIDAY] }), /wishes\[0\]\.words/],
    // Part of a word is no passage.
    [entry("free-day", { words: "Fri", dates: [FRIDAY] }), /wishes\[0\]\.words/],
    [entry("light-day", { dates: [MONDAY] }), /wishes\[0\]\.dates/],
    [entry("light-day", { dates: [] }), /wishes\[0\]\.dates/],
    [entry("not-after", { dates: ["Friday"], time: "20:00" }), /wishes\[0\]\.dates/],
    [entry("not-after"), /wishes\[0\]\.time/],
    [entry("not-before", { time: "8 PM" }), /wishes\[0\]\.time/],
    [entry("not-before", { time: "24:00" }), /wishes\[0\]\.time/],
    [entry("task-time", { taskId: "thesis", partOfDay: "morning" }), /wishes\[0\]\.taskId/],
    [entry("task-time", { partOfDay: "morning" }), /wishes\[0\]\.taskId/],
    [entry("task-time", { taskId: "essay" }), /wishes\[0\]\.partOfDay/],
  ];
  for (const [answer, problem] of cases) {
    assert.throws(() => readWishes([answer], WEEK), problem, JSON.stringify(answer));
  }
  const good = entry("light-day", { dates: [FRIDAY] });
  assert.throws(() => readWishes([good, cases[0][0]], WEEK), /wishes\[1\]\.words/);
  assert.equal(readWishes(Array(20).fill(good), WEEK).length, 1);
  assert.throws(() => readWishes(Array(21).fill(good), WEEK), /more than 20/);
});

test("a wish that the model lists twice counts once, whatever passage it gives for it", () => {
  const free = entry("free-day", { words: "Keep Friday light", dates: [FRIDAY, SATURDAY] });
  const read = readWishes([
    free,
    { ...free, words: "Friday", dates: [SATURDAY, FRIDAY, FRIDAY] },
    { ...free, dates: [FRIDAY] },
    entry("other", { words: "Finish it by Thursday" }),
    entry("other", { words: "the essay" }),
    entry("other", { words: "the essay", time: "08:00" }),
  ], WEEK);
  assert.deepEqual(read, [
    { words: "Keep Friday light", kind: "free-day", dates: [FRIDAY, SATURDAY] },
    { words: "Keep Friday light", kind: "free-day", dates: [FRIDAY] },
    { words: "Finish it by Thursday", kind: "other" },
    { words: "the essay", kind: "other" },
  ]);
});

test("without wishes from the student, the model may not make up any", () => {
  assert.throws(() => readWishes([entry("light-day", { dates: [FRIDAY] })], { ...WEEK, inWords: "" }), /words/);
  // A saved plan with such a reading would not load.
  assert.throws(() => readWishes([entry("other", { words: " " })], { ...WEEK, inWords: "🙂🙂" }), /words/);
});

test("a wish is found in a script that puts no spaces between words", () => {
  for (const [inWords, passage] of [
    ["星期五请轻松一点，晚上八点以后不要安排。", "星期五请轻松"],
    ["金曜日は軽めで夜は勉強しない", "金曜日は軽め"],
    ["금요일은 가볍게 해주세요", "금요일은 가볍게"],
  ]) {
    const wish = entry("light-day", { words: passage, dates: [FRIDAY] });
    assert.deepEqual(readWishes([wish], { ...WEEK, inWords }), [{ words: passage, kind: "light-day", dates: [FRIDAY] }]);
  }
});

test("a long passage is cut for the screen", () => {
  const passage = "keep Friday light because of the concert ".repeat(8).trim();
  const [wish] = readWishes([entry("light-day", { words: passage, dates: [FRIDAY] })], { ...WEEK, inWords: passage });
  assert.equal(wish.words.length, 120);
  assert.match(wish.words, /^keep Friday light .*…$/);
});

test("the wishes of a saved plan load only when LoadLens could have written them", () => {
  const saved = {
    inWords: "Keep Friday light",
    read: [
      { words: "Friday light", kind: "light-day", dates: [FRIDAY] },
      { words: "Friday", kind: "not-after", dates: null, time: "20:00" },
      { words: "Friday", kind: "task-time", taskId: "essay", partOfDay: "evening" },
      { words: "Friday", kind: "other" },
    ],
  };
  assert.deepEqual(parsePlanWishes(JSON.parse(JSON.stringify(saved))), saved);

  const withRead = (wish: unknown) => ({ ...saved, read: [wish] });
  const damaged: unknown[] = [
    null,
    [],
    { ...saved, inWords: "" },
    { ...saved, inWords: "x".repeat(LONGEST_WISHES + 1) },
    { ...saved, read: "none" },
    { ...saved, read: Array(21).fill(saved.read[0]) },
    withRead(null),
    withRead({ words: "Friday", kind: "holiday" }),
    withRead({ words: "", kind: "other" }),
    withRead({ words: "x".repeat(121), kind: "other" }),
    withRead({ words: "Friday", kind: "light-day", dates: ["2026-02-30"] }),
    withRead({ words: "Friday", kind: "light-day", dates: [7] }),
    withRead({ words: "Friday", kind: "not-after", dates: null, time: "late" }),
    withRead({ words: "Friday", kind: "task-time", taskId: "essay", partOfDay: "night" }),
    withRead({ words: "Friday", kind: "other", note: "more" }),
  ];
  for (const value of damaged) assert.throws(() => parsePlanWishes(value), Error, JSON.stringify(value).slice(0, 120));
});

test("a reading says in plain words what LoadLens measures", () => {
  const tasks = [task("essay", 120, { title: "Write the essay" })];
  const cases: Array<[PlannableWish, string]> = [
    [{ words, kind: "light-day", dates: [FRIDAY] }, "At most 1h of work on Friday"],
    [{ words, kind: "light-day", dates: [THURSDAY, FRIDAY, SATURDAY] }, "At most 1h of work each on Thursday, Friday, and Saturday"],
    [{ words, kind: "light-day", dates: null }, "At most 1h of work each day"],
    [{ words, kind: "free-day", dates: [SATURDAY, SUNDAY] }, "No work on Saturday and Sunday"],
    [{ words, kind: "free-day", dates: null }, "No work at all"],
    [{ words, kind: "not-after", dates: null, time: "20:00" }, "No work after 8:00 PM"],
    [{ words, kind: "not-before", dates: [FRIDAY], time: "09:30" }, "No work before 9:30 AM on Friday"],
    [{ words, kind: "task-time", taskId: "essay", partOfDay: "morning" }, "Write the essay before 12 PM"],
    [{ words, kind: "task-time", taskId: "essay", partOfDay: "afternoon" }, "Write the essay between 12 PM and 5 PM"],
    [{ words, kind: "task-time", taskId: "essay", partOfDay: "evening" }, "Write the essay after 5 PM"],
  ];
  for (const [wish, reading] of cases) assert.equal(wishReading(wish, tasks), reading);
});
