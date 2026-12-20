import assert from "node:assert/strict";
import { buildClaudePlanningContext } from "../../lib/loadlens/claude-schedule.ts";
import { buildPlan } from "../../lib/loadlens/scheduler.ts";
import type { SchedulingInput } from "../../lib/loadlens/types.ts";

/** The local scheduler's own plan, written in the shape the model must return. */
export function validSchedule(input: SchedulingInput) {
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
      const [matchingBlock] = unusedBlocks.splice(matchingIndex, 1);
      return { blockId: requiredBlock.id, startAt: matchingBlock.startAt };
    }),
  );
  return {
    placements,
    headline: "Required work fits while capacity stays protected",
    summary: "The generated schedule places required work before its deadlines and preserves the available capacity reserve.",
    whyThisPlan: [
      "Required priorities are placed before their deadlines.",
      "Preferred work windows protect capacity and reduce avoidable pressure.",
    ],
    tradeoffs: ["Some optional work remains later in the planning horizon."],
    nextStep: "Review the proposed blocks before accepting this schedule.",
  };
}
