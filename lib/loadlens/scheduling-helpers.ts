// Scheduling helpers shared by the scheduler, the AI planning context and the
// Coach context (T2), so all of them use one slot size and one rule for
// overlaps and hashes. Local days and times come from zoned-time.ts.

export const SLOT_MINUTES = 15;
export const SLOT_MS = SLOT_MINUTES * 60 * 1000;
export const MAX_SPLIT_BLOCK_MINUTES = 120;

export function roundUpToSlot(value: number) {
  return Math.ceil(value / SLOT_MS) * SLOT_MS;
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

/** FNV-1a, in base 36. Plan and Coach fingerprints depend on its exact output. */
export function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
