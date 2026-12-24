import assert from "node:assert/strict";
import { buildClaudePlanningContext } from "../../lib/loadlens/claude-schedule.ts";
import { buildPlan } from "../../lib/loadlens/scheduler.ts";
import type { SchedulingInput } from "../../lib/loadlens/types.ts";

/**
 * The local scheduler's own plan, written in the shape the model must return.
 * `moves` gives blocks another start: the one in the local plan, then the new one.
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
      const newStart = newStarts.get(Date.parse(startAt));
      newStarts.delete(Date.parse(startAt));
      return { blockId: requiredBlock.id, startAt: newStart ?? startAt };
    }),
  );
  assert.deepEqual([...newStarts], [], "the local plan has a block at the start of every move");
  return { placements };
}
