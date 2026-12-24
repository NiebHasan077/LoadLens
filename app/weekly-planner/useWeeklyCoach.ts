import { useCallback, useRef, useState } from "react";
import {
  reconcileCoachSelectedTarget,
  resolveCoachConversationTarget,
  type CoachSession,
  type CoachSessionAction,
  type CoachUndoOpportunity,
} from "@/lib/loadlens/coach-session";
import { COACH_MAX_CONTEXT_ITEMS, type CoachError } from "@/lib/loadlens/coach-contracts";
import type {
  CoachChangeProposal,
  CoachSuccessfulResponse,
} from "@/lib/loadlens/coach-response";
import {
  weeklyCoachItems,
  type WeeklyCoachState,
} from "@/lib/loadlens/coach-context";
import type { WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import {
  applyWeeklyCoachProposal as applyValidatedWeeklyCoachProposal,
  undoWeeklyCoachProposal,
} from "@/lib/loadlens/coach-weekly";
import { contextualPromptSessionActions } from "@/lib/loadlens/contextual-prompts";
import { weekIsOver } from "@/lib/loadlens/new-week";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import type { CalendarEditTarget } from "./CalendarItemEditor";

/**
 * The Weekly Planner's side of LoadLens Coach: opening and closing the
 * drawer, sending a message about the week, and applying or undoing a
 * change the student confirmed. The sessions of both planners live with the
 * caller, which passes the weekly one and a dispatch for it.
 */
export function useWeeklyCoach({
  commitWeeklyCoachAction,
  currentWeeklyCoachState,
  dispatch,
  weeklySession,
}: {
  commitWeeklyCoachAction: (nextState: WeeklyCoachState, action: WeeklyCoachAction) => void;
  currentWeeklyCoachState: () => WeeklyCoachState;
  dispatch: (action: CoachSessionAction) => void;
  weeklySession: CoachSession;
}) {
  const [coachOpen, setCoachOpen] = useState(false);
  const coachOriginRef = useRef<HTMLButtonElement | null>(null);
  const weeklyCoachButtonRef = useRef<HTMLButtonElement | null>(null);

  const closeCoach = useCallback(() => {
    setCoachOpen(false);
    window.setTimeout(() => {
      const origin = coachOriginRef.current;
      if (origin?.isConnected) origin.focus();
      else weeklyCoachButtonRef.current?.focus();
    }, 0);
  }, []);

  function reconcileWeeklyCoachTarget() {
    const current = weeklySession.selectedTarget;
    const reconciled = reconcileCoachSelectedTarget(
      current,
      weeklyCoachItems(currentWeeklyCoachState()),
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
    reconcileWeeklyCoachTarget();
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  function openCoachFromContextualPrompt(
    trigger: HTMLButtonElement,
    prompt: string,
  ) {
    reconcileWeeklyCoachTarget();
    contextualPromptSessionActions(prompt).forEach((action) =>
      dispatch(action),
    );
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  /** Opens the Coach about one item of the week, which it selects. */
  function openCoachForTarget(target: CalendarEditTarget) {
    const item = target.kind === "event" ? target.event : target.task;
    dispatch({
      type: "select-target",
      target: {
        id: item.id,
        kind: target.kind === "event" ? "fixed-event" : "flexible-task",
        name: item.title,
      },
    });
    coachOriginRef.current = weeklyCoachButtonRef.current;
    setCoachOpen(true);
  }

  async function requestWeeklyCoach(
    message: string,
    session: CoachSession,
  ): Promise<CoachSuccessfulResponse | CoachError> {
    const state = currentWeeklyCoachState();
    // No change fits in a week that is over, so asking would only use up a request.
    if (weekIsOver(state.settings, Date.now())) {
      return {
        type: "error",
        message: "This week is over. Start the new week, then ask again.",
        retryable: false,
      };
    }
    try {
      const contextItems = weeklyCoachItems(state);
      if (contextItems.length > COACH_MAX_CONTEXT_ITEMS) {
        return {
          type: "error",
          message: `This week holds more than the ${COACH_MAX_CONTEXT_ITEMS} events, tasks and planned blocks that the Coach can read. Delete some, then ask again.`,
          retryable: false,
        };
      }
      const selectedTarget = resolveCoachConversationTarget(
        session.selectedTarget,
        message,
        session.messages,
        contextItems,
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
          planner: "weekly",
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
        message: "LoadLens Coach could not reach the AI service. Your calendar is unchanged, and the local scheduler remains available.",
        retryable: true,
      };
    }
  }

  function applyCoachProposal(
    proposal: CoachChangeProposal,
  ): CoachUndoOpportunity {
    const applied = applyValidatedWeeklyCoachProposal(
      currentWeeklyCoachState(),
      proposal,
      Date.now(),
    );
    commitWeeklyCoachAction(applied.nextState, proposal.action as WeeklyCoachAction);
    return {
      id: `undo-${proposal.id}`,
      label: `Undo ${proposal.target.displayName}`,
      action: applied.undoAction,
      removedBlocks: applied.removedBlocks,
    };
  }

  function undoCoachChange(undo: CoachUndoOpportunity) {
    if (!undo.action || undo.action.planner !== "weekly") {
      throw new Error("No Weekly Planner action is available to undo");
    }
    const nextState = undoWeeklyCoachProposal(
      currentWeeklyCoachState(),
      undo.action,
      Date.now(),
      undo.removedBlocks,
    );
    commitWeeklyCoachAction(nextState, undo.action);
  }

  return {
    applyCoachProposal,
    closeCoach,
    coachOpen,
    openCoach,
    openCoachForTarget,
    openCoachFromContextualPrompt,
    requestWeeklyCoach,
    undoCoachChange,
    weeklyCoachButtonRef,
  };
}

export type WeeklyCoach = ReturnType<typeof useWeeklyCoach>;
