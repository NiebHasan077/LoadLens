import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  localDayKey,
  MAX_SPLIT_BLOCK_MINUTES,
  overlaps,
  roundUpToSlot,
  SLOT_MINUTES,
  SLOT_MS,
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

test("the day key is the student's local date, not the UTC date", () => {
  const lateEvening = Date.parse("2026-09-15T03:30:00Z");
  assert.equal(localDayKey(lateEvening, "America/Chicago"), "2026-09-14");
  assert.equal(localDayKey(lateEvening, "UTC"), "2026-09-15");
});

test("the hash stays the same, so plan and Coach fingerprints do not change", () => {
  assert.deepEqual(
    ["", "loadlens", "week-1|task-a"].map(stableHash),
    ["ztntfp", "1llj27d", "1qhcefi"],
  );
});

test("the scheduler, the AI planning context and the Coach context keep no copies", () => {
  for (const file of ["scheduler.ts", "claude-schedule.ts", "coach-context.ts"]) {
    const source = readFileSync(new URL(`../lib/loadlens/${file}`, import.meta.url), "utf8");
    assert.match(source, /from "\.\/scheduling-helpers\.ts"/, file);
    assert.doesNotMatch(
      source,
      /const SLOT_MINUTES =|const SLOT_MS =|const MAX_SPLIT_BLOCK_MINUTES =|function (overlaps|dayKey|localDayKey|stableHash|candidateHash|roundUpToSlot)\(/,
      file,
    );
  }
});
