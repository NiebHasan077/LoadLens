import {
  invertCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import {
  assertCoachStateFingerprint,
  buildWeeklyCoachContext,
  type WeeklyCoachState,
} from "./coach-context.ts";
import { compareWeeklyCoachImpact } from "./coach-impact.ts";
import type { CoachChangeProposal } from "./coach-response.ts";
import { restOfWeek } from "./replan.ts";
import type { ScheduledTaskBlock } from "./types.ts";

export type AppliedWeeklyCoachProposal = {
  nextState: WeeklyCoachState;
  undoAction: WeeklyCoachAction;
  /** The started blocks that a deleted task took with it, which Undo puts back. */
  removedBlocks: ScheduledTaskBlock[];
};

export function applyWeeklyCoachProposal(
  state: WeeklyCoachState,
  proposal: CoachChangeProposal,
  now: number,
): AppliedWeeklyCoachProposal {
  if (proposal.planner !== "weekly" || proposal.action.planner !== "weekly") {
    throw new Error("This proposal does not belong to the Weekly planner");
  }
  const currentContext = buildWeeklyCoachContext(state);
  assertCoachStateFingerprint(
    proposal.baseStateFingerprint,
    currentContext.stateFingerprint,
  );
  const { nextState } = compareWeeklyCoachImpact(state, proposal.action, now);
  return {
    nextState,
    undoAction: invertCoachAction(proposal.action),
    removedBlocks: restOfWeek(state, state.plan, now).started.filter(
      (block) => !nextState.tasks.some((task) => task.id === block.taskId),
    ),
  };
}

export function undoWeeklyCoachProposal(
  state: WeeklyCoachState,
  undoAction: WeeklyCoachAction,
  now: number,
  removedBlocks: ScheduledTaskBlock[] = [],
) {
  const plan = { ...state.plan, blocks: [...state.plan.blocks, ...removedBlocks] };
  return compareWeeklyCoachImpact({ ...state, plan }, undoAction, now).nextState;
}
