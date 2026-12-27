import { useRef } from "react";
import type { CoachError, CoachPlanner } from "@/lib/loadlens/coach-contracts";
import type {
  CoachChangeProposal,
  CoachSuccessfulResponse,
} from "@/lib/loadlens/coach-response";
import {
  coachTargetAfterAction,
  newCoachRequest,
  type CoachRequest,
  type CoachSession,
  type CoachSessionAction,
  type CoachSessionMessage,
  type CoachUndoOpportunity,
} from "@/lib/loadlens/coach-session";
import { doneInWords } from "@/lib/loadlens/coach-words";

/** The session of a planner's Coach, and what the planner does for it. */
export type CoachConversation = {
  onApplyProposal: (proposal: CoachChangeProposal) => CoachUndoOpportunity;
  onDispatch: (action: CoachSessionAction) => void;
  onRequest: (
    message: string,
    session: CoachSession,
    signal: AbortSignal,
  ) => Promise<CoachSuccessfulResponse | CoachError>;
  onUndo: (undo: CoachUndoOpportunity) => void;
  planner: CoachPlanner;
  session: CoachSession;
};

let messageCount = 0;

function newMessage(message: Omit<CoachSessionMessage, "id">): CoachSessionMessage {
  messageCount += 1;
  return { id: `${message.role}-${messageCount}`, ...message };
}

/**
 * What a student can do in the Coach. Each step goes to the session, and the
 * keyboard focus to where the student goes on: a button that goes away with what
 * it does leaves it to the messages, which say what came of it.
 */
export function useCoachConversation({
  onApplyProposal,
  onDispatch,
  onRequest,
  onUndo,
  planner,
  session,
}: CoachConversation) {
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);

  function goOnFromTheMessages() {
    messagesRef.current?.focus();
  }

  /** Once the text that it gets is in it. */
  function goOnInTheComposer() {
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function coachSays(responseType: CoachSessionMessage["responseType"], text: string, canRetry = false) {
    onDispatch({
      type: "append-messages",
      messages: [newMessage({ role: "coach", responseType, text, canRetry })],
    });
  }

  /** Asks the Coach. A question that is asked again stands in the messages already. */
  async function ask(message: string, isAskedAgain = false) {
    const question = message.trim();
    if (!question || session.request) return;
    const request = newCoachRequest();
    onDispatch({
      type: "ask",
      request,
      question: isAskedAgain ? null : newMessage({ role: "student", responseType: null, text: question }),
    });
    let reply: CoachSuccessfulResponse | CoachError;
    try {
      reply = await onRequest(question, session, request.controller.signal);
    } catch {
      reply = {
        type: "error",
        message: "LoadLens Coach could not complete that request. No calendar changes were made.",
        retryable: true,
      };
    }
    onDispatch({
      type: "reply",
      request,
      message: newMessage({
        role: "coach",
        responseType: reply.type,
        text: reply.message,
        canRetry: reply.type === "error" && reply.retryable,
        ...(reply.type === "answer" && "facts" in reply ? { facts: reply.facts } : {}),
      }),
      proposal: reply.type === "change_proposal" ? reply : null,
    });
  }

  function askAgain(question: string) {
    void ask(question, true);
    goOnFromTheMessages();
  }

  function stop(request: CoachRequest) {
    request.controller.abort();
    onDispatch({
      type: "reply",
      request,
      message: newMessage({
        role: "coach",
        responseType: "stopped",
        text: "You stopped this question. Nothing in your calendar has changed.",
        canRetry: true,
      }),
      proposal: null,
    });
    composerRef.current?.focus();
  }

  function stopDiscussing() {
    onDispatch({ type: "select-target", target: null });
    goOnFromTheMessages();
  }

  function startNewConversation() {
    session.request?.controller.abort();
    onDispatch({ type: "new-conversation" });
    goOnInTheComposer();
  }

  function choosePrompt(prompt: string) {
    onDispatch({ type: "set-draft", draft: prompt });
    goOnInTheComposer();
  }

  function applyProposal(proposal: CoachChangeProposal) {
    goOnFromTheMessages();
    const done = `${proposal.target.displayName} ${doneInWords(proposal.action)}`;
    try {
      const undo = onApplyProposal(proposal);
      onDispatch({ type: "set-proposal", proposal: null });
      onDispatch({ type: "set-undo", undo });
      onDispatch({ type: "select-target", target: coachTargetAfterAction(proposal.action) });
      coachSays(
        "answer",
        planner === "weekly"
          ? `${done}. LoadLens recalculated the week and left the resulting schedule as a proposal for you to review.`
          : `${done}. LoadLens recalculated the course draft.`,
      );
    } catch (error) {
      onDispatch({ type: "set-proposal", proposal: null });
      coachSays(
        "error",
        error instanceof Error
          ? `${error.message}. No calendar changes were made.`
          : "That proposal could not be applied. No calendar changes were made.",
        true,
      );
    }
  }

  function editProposal(proposal: CoachChangeProposal) {
    onDispatch({ type: "set-draft", draft: proposal.requestedSummary });
    onDispatch({ type: "set-proposal", proposal: null });
    goOnInTheComposer();
  }

  function cancelProposal() {
    goOnFromTheMessages();
    onDispatch({ type: "set-proposal", proposal: null });
    coachSays("answer", "Proposal canceled. No calendar change was made.");
  }

  function undoLastChange(undo: CoachUndoOpportunity) {
    goOnFromTheMessages();
    try {
      onUndo(undo);
      onDispatch({ type: "set-undo", undo: null });
      if (undo.action) onDispatch({ type: "select-target", target: coachTargetAfterAction(undo.action) });
      coachSays(
        "answer",
        planner === "weekly"
          ? "The last Coach change was undone and the week was recalculated."
          : "The last Coach change was undone and the course draft was recalculated.",
      );
    } catch {
      onDispatch({ type: "set-undo", undo: null });
      coachSays("error", "The last change could not be undone safely.");
    }
  }

  return {
    applyProposal,
    ask,
    askAgain,
    cancelProposal,
    choosePrompt,
    composerRef,
    editProposal,
    messagesRef,
    startNewConversation,
    stop,
    stopDiscussing,
    undoLastChange,
  };
}
