// Scheduling helpers shared by the scheduler, the AI planning context and the
// Coach context (T2), so all of them use one slot size and one rule for
// overlaps and hashes. Local days and times come from zoned-time.ts.

import type { Priority, ScheduledTaskBlock } from "./types.ts";

export const SLOT_MINUTES = 15;
export const SLOT_MS = SLOT_MINUTES * 60 * 1000;
export const MAX_SPLIT_BLOCK_MINUTES = 120;

export function roundUpToSlot(value: number) {
  return Math.ceil(value / SLOT_MS) * SLOT_MS;
}

/** The order in which priorities get time. */
export const PRIORITY_RANK: Record<Priority, number> = { must: 0, should: 1, could: 2 };

/** The longest minimum block with which this much work still adds up out of split blocks. */
export function longestMinimumBlock(minutes: number) {
  const blockCount = Math.ceil(minutes / MAX_SPLIT_BLOCK_MINUTES);
  return Math.floor(minutes / blockCount / SLOT_MINUTES) * SLOT_MINUTES;
}

/** The start of each slot that lies wholly in one of the ranges, once and in order, however they overlap. */
export function slotStarts(ranges: readonly { start: number; end: number }[]) {
  const starts = new Set<number>();
  for (const { start, end } of ranges) {
    for (let slot = roundUpToSlot(start); slot + SLOT_MS <= end; slot += SLOT_MS) starts.add(slot);
  }
  return [...starts].sort((left, right) => left - right);
}

/** Half-open intervals: two that only touch do not overlap. */
export function overlaps(startA: number, endA: number, startB: number, endB: number) {
  return startA < endB && startB < endA;
}

/** The minutes that blocks take together. */
export function minutesOf(blocks: readonly { startAt: string; endAt: string }[]) {
  return blocks.reduce(
    (total, block) => total + (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000,
    0,
  );
}

/** What a block holds and when, as one text. Two plans that share it have that work at the same time. */
export function blockKey({ endAt, startAt, taskId }: Pick<ScheduledTaskBlock, "endAt" | "startAt" | "taskId">) {
  return `${taskId} ${Date.parse(startAt)} ${Date.parse(endAt)}`;
}

/** FNV-1a, in base 36. Plan and Coach fingerprints depend on its exact output. */
export function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
