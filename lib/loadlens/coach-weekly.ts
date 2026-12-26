import {
  invertCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import {
  assertCoachStateFingerprint,
  weeklyStateFingerprint,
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
  assertCoachStateFingerprint(
    proposal.baseStateFingerprint,
    weeklyStateFingerprint(state),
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

/** The block up to where work that has started since took its place, or nothing if that took all of it. */
function untilReplaced(
  block: ScheduledTaskBlock,
  startedSince: ScheduledTaskBlock[],
): ScheduledTaskBlock[] {
  const start = Date.parse(block.startAt);
  const endAt = startedSince
    .filter((other) => Date.parse(other.endAt) > start)
    .map((other) => other.startAt)
    .reduce((first, next) => Date.parse(next) < Date.parse(first) ? next : first, block.endAt);
  return Date.parse(endAt) > start ? [{ ...block, endAt }] : [];
}

/**
 * Takes a change back at `now`. `removedBlocks` are the started blocks of a
 * task that the change deleted. They return as the work that was done, up to
 * the moment other work took their place.
 */
export function undoWeeklyCoachProposal(
  state: WeeklyCoachState,
  undoAction: WeeklyCoachAction,
  now: number,
  removedBlocks: ScheduledTaskBlock[] = [],
) {
  const { started } = restOfWeek(state, state.plan, now);
  const returning = removedBlocks.flatMap((block) => untilReplaced(block, started));
  const plan = { ...state.plan, blocks: [...state.plan.blocks, ...returning] };
  return compareWeeklyCoachImpact({ ...state, plan }, undoAction, now).nextState;
}
