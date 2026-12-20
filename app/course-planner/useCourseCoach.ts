import { useCallback, useRef, useState } from "react";
import {
  reconcileCoachSelectedTarget,
  resolveCoachConversationTarget,
  type CoachSession,
  type CoachSessionAction,
  type CoachUndoOpportunity,
} from "@/lib/loadlens/coach-session";
import type { CoachError } from "@/lib/loadlens/coach-contracts";
import type {
  CoachChangeProposal,
  CoachSuccessfulResponse,
} from "@/lib/loadlens/coach-response";
import {
  buildCourseCoachContext,
  type CourseCoachState,
} from "@/lib/loadlens/coach-context";
import type { CourseCoachAction } from "@/lib/loadlens/coach-actions";
import {
  applyCourseCoachProposal,
  undoCourseCoachProposal,
} from "@/lib/loadlens/coach-courses";
import { contextualPromptSessionActions } from "@/lib/loadlens/contextual-prompts";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import type { CourseCalendarTarget } from "./task-draft";

/**
 * The Course Planner's side of LoadLens Coach: opening and closing the
 * drawer, sending a message about the draft semester, and applying or
 * undoing a change the student confirmed. The session lives with the
 * caller, which passes it and a dispatch for it, and `commitCourseCoachChange`
 * stores the state that a confirmed change or its undo produced.
 */
export function useCourseCoach({
  commitCourseCoachChange,
  courseSession,
  currentCourseCoachState,
  dispatch,
}: {
  commitCourseCoachChange: (nextState: CourseCoachState) => void;
  courseSession: CoachSession;
  currentCourseCoachState: () => CourseCoachState;
  dispatch: (action: CoachSessionAction) => void;
}) {
  const [coachOpen, setCoachOpen] = useState(false);
  const coachOriginRef = useRef<HTMLButtonElement | null>(null);
  const courseCoachButtonRef = useRef<HTMLButtonElement | null>(null);

  const closeCoach = useCallback(() => {
    setCoachOpen(false);
    window.setTimeout(() => {
      const origin = coachOriginRef.current;
      if (origin?.isConnected) origin.focus();
      else courseCoachButtonRef.current?.focus();
    }, 0);
  }, []);

  function reconcileCourseCoachTarget() {
    const current = courseSession.selectedTarget;
    const reconciled = reconcileCoachSelectedTarget(
      current,
      buildCourseCoachContext(currentCourseCoachState()).items,
    );
    if (
      reconciled?.id !== current?.id ||
      reconciled?.kind !== current?.kind ||
      reconciled?.name !== current?.name
    ) {
      dispatch({ type: "select-target", target: reconciled });
    }
    return reconciled;
  }

  function openCoach(trigger: HTMLButtonElement) {
    reconcileCourseCoachTarget();
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  function openCoachFromContextualPrompt(
    trigger: HTMLButtonElement,
    prompt: string,
  ) {
    reconcileCourseCoachTarget();
    contextualPromptSessionActions(prompt).forEach(dispatch);
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  /** Opens the Coach about one course or task of the draft, which it selects. */
  function openCoachForTarget(
    target: Exclude<CourseCalendarTarget, { kind: "create" }>,
  ) {
    dispatch({
      type: "select-target",
      target: target.kind === "course"
        ? {
            id: target.course.id,
            kind: "course-section",
            name: `${target.course.code} ${target.course.title}`,
          }
        : {
            id: target.commitment.id,
            kind: "weekly-commitment",
            name: target.commitment.title,
          },
    });
    coachOriginRef.current = courseCoachButtonRef.current;
    setCoachOpen(true);
  }

  async function requestCourseCoach(
    message: string,
    session: CoachSession,
  ): Promise<CoachSuccessfulResponse | CoachError> {
    try {
      const state = currentCourseCoachState();
      const selectedTarget = resolveCoachConversationTarget(
        session.selectedTarget,
        message,
        session.messages,
        buildCourseCoachContext(state).items,
      );
      if (
        selectedTarget?.id !== session.selectedTarget?.id ||
        selectedTarget?.kind !== session.selectedTarget?.kind ||
        selectedTarget?.name !== session.selectedTarget?.name
      ) {
        dispatch({ type: "select-target", target: selectedTarget });
      }
      const response = await fetchWithTimeout("/api/claude/coach", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          planner: "courses",
          message,
          recentMessages: session.messages.map(({ role, text }) => ({ role, text })),
          selectedTarget: selectedTarget
            ? { id: selectedTarget.id, kind: selectedTarget.kind }
            : null,
          state,
        }),
      }, browserWaitMs("coach"));
      const result = await response.json() as CoachSuccessfulResponse | CoachError;
      if (
        !result ||
        !["answer", "clarification", "change_proposal", "limitation", "error"].includes(result.type)
      ) {
        throw new Error("Invalid Coach response");
      }
      return result;
    } catch {
      return {
        type: "error",
        message: "LoadLens Coach could not reach the AI service. Your calendar is unchanged, and local course-planning tools remain available.",
        retryable: true,
      };
    }
  }

  function applyCoachProposal(
    proposal: CoachChangeProposal,
  ): CoachUndoOpportunity {
    const applied = applyCourseCoachProposal(currentCourseCoachState(), proposal);
    commitCourseCoachChange(applied.nextState);
    return {
      id: `undo-${proposal.id}`,
      label: `Undo ${proposal.target.displayName}`,
      action: applied.undoAction,
    };
  }

  function undoCoachChange(undo: CoachUndoOpportunity) {
    if (!undo.action || undo.action.planner !== "courses") {
      throw new Error("No Course Planner action is available to undo");
    }
    const nextState = undoCourseCoachProposal(
      currentCourseCoachState(),
      undo.action as CourseCoachAction,
    );
    commitCourseCoachChange(nextState);
  }

  return {
    applyCoachProposal,
    closeCoach,
    coachOpen,
    courseCoachButtonRef,
    openCoach,
    openCoachForTarget,
    openCoachFromContextualPrompt,
    requestCourseCoach,
    undoCoachChange,
  };
}
