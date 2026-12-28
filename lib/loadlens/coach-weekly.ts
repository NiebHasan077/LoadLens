import {
  deadlineOf,
  invertCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import {
  assertCoachStateFingerprint,
  coachStateFingerprint,
  weeklyStateFingerprint,
  type WeeklyCoachState,
} from "./coach-context.ts";
import { compareWeeklyCoachImpact } from "./coach-impact.ts";
import type { CoachChangeProposal } from "./coach-response.ts";
import type { WaitingDeadline } from "./later-work.ts";
import { restOfWeek, withBlocksBack } from "./replan.ts";
import type { ScheduledTaskBlock } from "./types.ts";

export type AppliedWeeklyCoachProposal = {
  nextState: WeeklyCoachState;
  undoAction: WeeklyCoachAction;
  /** The started blocks that a deleted task took with it, which Undo puts back. */
  removedBlocks: ScheduledTaskBlock[];
};

/** What a proposal for a deadline rests on. The fingerprint of the week leaves out what waits. */
function waitingFingerprint({ deadlineAt, title }: Partial<WaitingDeadline> = {}) {
  return coachStateFingerprint({ deadlineAt, title });
}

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
  const { action } = proposal;
  const waiting = deadlineOf(action);
  if (waiting) {
    assertCoachStateFingerprint(
      waitingFingerprint(waiting),
      waitingFingerprint(state.waitingDeadlines?.find(({ id }) => id === waiting.id)),
    );
  }
  const { nextState } = compareWeeklyCoachImpact(state, action, now);
  return {
    nextState,
    undoAction: invertCoachAction(action),
    removedBlocks: restOfWeek(state, state.plan, now).started.filter(
      (block) => !nextState.tasks.some((task) => task.id === block.taskId),
    ),
  };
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
  const plan = withBlocksBack(state, state.plan, removedBlocks, now);
  return compareWeeklyCoachImpact({ ...state, plan }, undoAction, now).nextState;
}
