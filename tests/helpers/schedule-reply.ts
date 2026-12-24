import assert from "node:assert/strict";
import { buildClaudePlanningContext } from "../../lib/loadlens/planning-context.ts";
import { buildPlan } from "../../lib/loadlens/scheduler.ts";
import type { SchedulingInput } from "../../lib/loadlens/types.ts";

/**
 * The local scheduler's own plan, written in the shape the model must return
 * when the student wrote no wishes. `moves` gives blocks another start: the
 * one in the local plan, then the new one.
 */
export function validSchedule(input: SchedulingInput, moves: Record<string, string> = {}) {
  const newStarts = new Map(Object.entries(moves).map(([from, to]) => [Date.parse(from), to]));
  const baseline = buildPlan(input);
  const context = buildClaudePlanningContext(input);
  const unusedBlocks = [...baseline.blocks];
  const placements = context.tasks.flatMap((task) =>
    task.requiredBlocks.map((requiredBlock) => {
      const matchingIndex = unusedBlocks.findIndex(
        (block) =>
          block.taskId === task.id &&
          (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000 ===
            requiredBlock.durationMinutes,
      );
      assert.notEqual(matchingIndex, -1);
      const [{ startAt }] = unusedBlocks.splice(matchingIndex, 1);
      const start = Date.parse(startAt);
      const newStart = newStarts.get(start);
      newStarts.delete(start);
      const candidate = requiredBlock.candidateStartAts.find((option) => Date.parse(option) === start);
      assert.ok(candidate, "the local plan starts each block at one of its candidates");
      return { blockId: requiredBlock.id, startAt: newStart ?? candidate };
    }),
  );
  assert.deepEqual([...newStarts], [], "the local plan has a block at the start of every move");
  return { wishes: [] as object[], placements };
}

/** One wish as the model writes it down, with null for what its kind does not need. */
export function wishEntry(words: string, kind: string, fields: object = {}) {
  return { words, kind, dates: null, time: null, taskId: null, partOfDay: null, ...fields };
}
