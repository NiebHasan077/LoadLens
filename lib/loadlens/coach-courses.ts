import {
  invertCoachAction,
  type CourseCoachAction,
} from "./coach-actions.ts";
import {
  assertCoachStateFingerprint,
  buildCourseCoachContext,
  type CourseCoachState,
} from "./coach-context.ts";
import { compareCourseCoachImpact } from "./coach-impact.ts";
import type { CoachChangeProposal } from "./coach-response.ts";

export type AppliedCourseCoachProposal = {
  nextState: CourseCoachState;
  undoAction: CourseCoachAction;
};

export function applyCourseCoachProposal(
  state: CourseCoachState,
  proposal: CoachChangeProposal,
): AppliedCourseCoachProposal {
  if (proposal.planner !== "courses" || proposal.action.planner !== "courses") {
    throw new Error("This proposal does not belong to the Course planner");
  }
  const currentContext = buildCourseCoachContext(state);
  assertCoachStateFingerprint(
    proposal.baseStateFingerprint,
    currentContext.stateFingerprint,
  );
  const comparison = compareCourseCoachImpact(state, proposal.action);
  return {
    nextState: comparison.nextState,
    undoAction: invertCoachAction(proposal.action),
  };
}

export function undoCourseCoachProposal(
  state: CourseCoachState,
  undoAction: CourseCoachAction,
) {
  return compareCourseCoachImpact(state, undoAction).nextState;
}
