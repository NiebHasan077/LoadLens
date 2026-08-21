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

export type AppliedWeeklyCoachProposal = {
  nextState: WeeklyCoachState;
  undoAction: WeeklyCoachAction;
};

export function applyWeeklyCoachProposal(
  state: WeeklyCoachState,
  proposal: CoachChangeProposal,
): AppliedWeeklyCoachProposal {
  if (proposal.planner !== "weekly" || proposal.action.planner !== "weekly") {
    throw new Error("This proposal does not belong to the Weekly planner");
  }
  const currentContext = buildWeeklyCoachContext(state);
  assertCoachStateFingerprint(
    proposal.baseStateFingerprint,
    currentContext.stateFingerprint,
  );
  const comparison = compareWeeklyCoachImpact(state, proposal.action);
  return {
    nextState: comparison.nextState,
    undoAction: invertCoachAction(proposal.action),
  };
}

export function undoWeeklyCoachProposal(
  state: WeeklyCoachState,
  undoAction: WeeklyCoachAction,
) {
  return compareWeeklyCoachImpact(state, undoAction).nextState;
}
