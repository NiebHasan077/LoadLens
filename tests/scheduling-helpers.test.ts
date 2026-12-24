import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  MAX_SPLIT_BLOCK_MINUTES,
  overlaps,
  roundUpToSlot,
  SLOT_MINUTES,
  SLOT_MS,
  slotStarts,
  stableHash,
} from "../lib/loadlens/scheduling-helpers.ts";

test("one slot size and one block limit for every scheduling module", () => {
  assert.equal(SLOT_MINUTES, 15);
  assert.equal(SLOT_MS, 15 * 60_000);
  assert.equal(MAX_SPLIT_BLOCK_MINUTES, 120);
  const slotStart = Date.parse("2026-09-14T14:00:00Z");
  assert.equal(roundUpToSlot(slotStart), slotStart);
  assert.equal(roundUpToSlot(slotStart + 1), slotStart + SLOT_MS);
});

test("intervals that only touch do not overlap", () => {
  assert.equal(overlaps(0, 10, 10, 20), false);
  assert.equal(overlaps(0, 10, 9, 20), true);
  assert.equal(overlaps(5, 6, 0, 10), true);
});

test("each quarter hour of overlapping ranges counts once, and only when all of it fits", () => {
  const minutes = (...values: number[]) => values.map((value) => value * 60_000);
  const range = (from: number, to: number) => ({ start: from * 60_000, end: to * 60_000 });
  assert.deepEqual(slotStarts([range(30, 75), range(0, 50), range(10, 40)]), minutes(0, 15, 30, 45, 60));
  assert.deepEqual(slotStarts([range(1, 29), range(60, 60), range(90, 30)]), []);
});

test("the hash stays the same, so plan and Coach fingerprints do not change", () => {
  assert.deepEqual(
    ["", "loadlens", "week-1|task-a"].map(stableHash),
    ["ztntfp", "1llj27d", "1qhcefi"],
  );
});

test("the scheduler, the AI planning context and the Coach context keep no copies", () => {
  for (const file of ["scheduler.ts", "planning-context.ts", "claude-schedule.ts", "coach-context.ts"]) {
    const source = readFileSync(new URL(`../lib/loadlens/${file}`, import.meta.url), "utf8");
    assert.match(source, /from "\.\/scheduling-helpers\.ts"/, file);
    assert.doesNotMatch(
      source,
      /const SLOT_MINUTES =|const SLOT_MS =|const MAX_SPLIT_BLOCK_MINUTES =|function (overlaps|dayKey|localDayKey|localMinuteOfDay|stableHash|candidateHash|roundUpToSlot)\(/,
      file,
    );
  }
});
