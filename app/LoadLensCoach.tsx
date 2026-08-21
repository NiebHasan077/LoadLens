"use client";

import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  coachTargetAfterAction,
  type CoachSession,
  type CoachSessionAction,
  type CoachUndoOpportunity,
} from "@/lib/loadlens/coach-session";
import type {
  CoachError,
  CoachPlanner,
} from "@/lib/loadlens/coach-contracts";
import type {
  CoachChangeProposal,
  CoachSuccessfulResponse,
} from "@/lib/loadlens/coach-response";

const promptChips = [
  "What is my busiest day?",
  "Move this task",
  "Explain this conflict",
];

let coachMessageSequence = 0;

function nextMessageId(prefix: string) {
  coachMessageSequence += 1;
  return `${prefix}-${coachMessageSequence}`;
}

function isValidatedProposal(
  proposal: CoachSession["pendingProposal"],
): proposal is CoachChangeProposal {
  return Boolean(proposal && "action" in proposal);
}

function displayFactValue(value: string | number | string[] | number[]) {
  return Array.isArray(value) ? value.join(", ") || "None" : String(value);
}

export function LoadLensCoach({
  isOpen,
  onClose,
  onDispatch,
  onApplyProposal,
  onRequest,
  onUndo,
  planner,
  session,
}: {
  isOpen: boolean;
  onClose: () => void;
  onDispatch: (action: CoachSessionAction) => void;
  onApplyProposal: (proposal: CoachChangeProposal) => CoachUndoOpportunity;
  onRequest: (
    message: string,
    session: CoachSession,
  ) => Promise<CoachSuccessfulResponse | CoachError>;
  onUndo: (undo: CoachUndoOpportunity) => void;
  planner: CoachPlanner;
  session: CoachSession;
}) {
  const drawerRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const messageEndRef = useRef<HTMLDivElement>(null);
  const proposalRef = useRef<HTMLElement>(null);
  const requestSequenceRef = useRef<Record<CoachPlanner, number>>({
    weekly: 0,
    courses: 0,
  });

  useEffect(() => {
    if (!isOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focusTimer = window.setTimeout(() => composerRef.current?.focus(), 0);

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab" || !drawerRef.current) return;
      const focusable = [...drawerRef.current.querySelectorAll<HTMLElement>(
        'button:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      )].filter((element) => !element.hasAttribute("hidden"));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen) return;
    if (session.pendingProposal) {
      proposalRef.current?.scrollIntoView({ block: "start" });
      return;
    }
    messageEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [isOpen, session.messages, session.pendingProposal, session.requestState]);

  if (!isOpen) return null;

  async function requestReply(message: string, appendStudent: boolean) {
    const trimmed = message.trim();
    if (!trimmed || session.requestState === "loading") return;
    requestSequenceRef.current[planner] += 1;
    const requestSequence = requestSequenceRef.current[planner];
    if (appendStudent) {
      onDispatch({
        type: "append-messages",
        messages: [{
          id: nextMessageId("student"),
          role: "student",
          responseType: null,
          text: trimmed,
        }],
      });
    }
    onDispatch({ type: "set-draft", draft: "" });
    onDispatch({ type: "set-proposal", proposal: null });
    onDispatch({ type: "set-request-state", requestState: "loading" });

    try {
      const reply = await onRequest(trimmed, session);
      if (requestSequenceRef.current[planner] !== requestSequence) return;
      onDispatch({
        type: "append-messages",
        messages: [{
          id: nextMessageId("coach"),
          role: "coach",
          responseType: reply.type,
          text: reply.message,
          ...(reply.type === "answer" && "facts" in reply
            ? { facts: reply.facts }
            : {}),
        }],
      });
      onDispatch({
        type: "set-request-state",
        requestState: reply.type === "error" ? "error" : "idle",
      });
      if (reply.type === "change_proposal") {
        onDispatch({
          type: "set-proposal",
          proposal: reply,
        });
      }
    } catch {
      if (requestSequenceRef.current[planner] !== requestSequence) return;
      onDispatch({
        type: "append-messages",
        messages: [{
          id: nextMessageId("coach"),
          role: "coach",
          responseType: "error",
          text: "LoadLens Coach could not complete that request. No calendar changes were made.",
        }],
      });
      onDispatch({ type: "set-request-state", requestState: "error" });
    }
  }

  function submit() {
    void requestReply(session.draft, true);
  }

  function handleComposerKeyDown(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  function startNewConversation() {
    requestSequenceRef.current[planner] += 1;
    onDispatch({ type: "new-conversation" });
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function choosePrompt(prompt: string) {
    onDispatch({ type: "set-draft", draft: prompt });
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function applyPreview() {
    const proposal = session.pendingProposal;
    if (!proposal) return;
    if (isValidatedProposal(proposal)) {
      try {
        const undo = onApplyProposal(proposal);
        onDispatch({ type: "set-proposal", proposal: null });
        onDispatch({ type: "set-undo", undo });
        onDispatch({
          type: "select-target",
          target: coachTargetAfterAction(proposal.action),
        });
        onDispatch({
          type: "append-messages",
          messages: [{
            id: nextMessageId("coach"),
            role: "coach",
            responseType: "answer",
            text: planner === "weekly"
              ? `${proposal.target.displayName} was updated. LoadLens recalculated the week and left the resulting schedule as a proposal for you to review.`
              : `${proposal.target.displayName} was updated. LoadLens recalculated the course draft and saved the confirmed commitment change.`,
          }],
        });
      } catch (error) {
        onDispatch({ type: "set-proposal", proposal: null });
        onDispatch({
          type: "append-messages",
          messages: [{
            id: nextMessageId("coach"),
            role: "coach",
            responseType: "error",
            text: error instanceof Error
              ? `${error.message}. No calendar changes were made.`
              : "That proposal could not be applied. No calendar changes were made.",
          }],
        });
      }
      return;
    }
    onDispatch({ type: "set-proposal", proposal: null });
    onDispatch({
      type: "append-messages",
      messages: [{
        id: nextMessageId("coach"),
        role: "coach",
        responseType: "error",
        text: "That preview was not validated against the current planner, so no calendar change was made.",
      }],
    });
  }

  function editPreview() {
    const proposal = session.pendingProposal;
    if (!proposal) return;
    onDispatch({ type: "set-draft", draft: proposal.requestedSummary });
    onDispatch({ type: "set-proposal", proposal: null });
    window.setTimeout(() => composerRef.current?.focus(), 0);
  }

  function cancelPreview() {
    onDispatch({ type: "set-proposal", proposal: null });
    onDispatch({
      type: "append-messages",
      messages: [{
        id: nextMessageId("coach"),
        role: "coach",
        responseType: "answer",
        text: "Proposal canceled. No calendar change was made.",
      }],
    });
  }

  function undoPreview() {
    const undo = session.undoOpportunity;
    if (!undo) return;
    try {
      onUndo(undo);
      onDispatch({ type: "set-undo", undo: null });
      if (undo.action) {
        onDispatch({
          type: "select-target",
          target: coachTargetAfterAction(undo.action),
        });
      }
      onDispatch({
        type: "append-messages",
        messages: [{
          id: nextMessageId("coach"),
          role: "coach",
          responseType: "answer",
          text: planner === "weekly"
            ? "The last Coach change was undone and the week was recalculated."
            : "The last Coach change was undone and the course draft was recalculated.",
        }],
      });
    } catch {
      onDispatch({ type: "set-undo", undo: null });
      onDispatch({
        type: "append-messages",
        messages: [{
          id: nextMessageId("coach"),
          role: "coach",
          responseType: "error",
          text: "The last change could not be undone safely.",
        }],
      });
    }
  }

  const lastStudentMessage = [...session.messages]
    .reverse()
    .find((message) => message.role === "student")?.text;
  const latestMessageId = session.messages.at(-1)?.id;
  const validatedPendingProposal = isValidatedProposal(session.pendingProposal)
    ? session.pendingProposal
    : null;

  return (
    <div className="coach-overlay" data-testid="coach-overlay" onMouseDown={onClose}>
      <section
        aria-describedby="coach-boundary-note"
        aria-labelledby="coach-drawer-title"
        aria-modal="true"
        className="coach-drawer"
        data-planner={planner}
        onMouseDown={(event) => event.stopPropagation()}
        ref={drawerRef}
        role="dialog"
      >
        <header className="coach-heading">
          <div className="coach-title-row">
            <span className="coach-orbit" aria-hidden="true"><i /><i /><i /></span>
            <div>
              <span className="section-kicker">{planner === "weekly" ? "Weekly planner" : "Course planner"}</span>
              <h2 id="coach-drawer-title">LoadLens Coach</h2>
            </div>
          </div>
          <div className="coach-heading-actions">
            <button className="coach-new-button" onClick={startNewConversation} type="button">
              New conversation
            </button>
            <button aria-label="Close LoadLens Coach" className="coach-close-button" onClick={onClose} type="button">×</button>
          </div>
        </header>

        <p className="coach-boundary-note" id="coach-boundary-note">
          {planner === "weekly"
            ? "The AI service interprets your request; LoadLens rereads the current week, validates every effect, and requires Apply before changing one personal item."
            : "The AI service interprets your request; LoadLens rereads the current course draft, validates every effect, and requires Apply before changing one weekly commitment. Official course meetings stay read-only."}
        </p>

        {session.selectedTarget && (
          <div className="coach-selected-target" aria-label={`Discussing ${session.selectedTarget.name}`}>
            <span>Discussing: <strong>{session.selectedTarget.name}</strong></span>
            <button
              aria-label={`Stop discussing ${session.selectedTarget.name}`}
              onClick={() => onDispatch({ type: "select-target", target: null })}
              type="button"
            >×</button>
          </div>
        )}

        <div aria-label="LoadLens Coach messages" aria-live="polite" className="coach-messages" role="log">
          {session.messages.length === 0 ? (
            <div className="coach-welcome">
              <span className="coach-welcome-sticker" aria-hidden="true">✦</span>
              <h3>Make one planning question simpler.</h3>
              <p>Ask about workload or describe one personal schedule change. The connected Coach will always validate before showing Apply.</p>
            </div>
          ) : (
            session.messages.map((message) => (
              <article
                className={`coach-message ${message.role} ${message.responseType ?? "student-note"}`}
                data-response-type={message.responseType ?? undefined}
                key={message.id}
              >
                <span>{message.role === "student" ? "You" : "LoadLens Coach"}</span>
                <p>{message.text}</p>
                {message.facts && message.facts.length > 0 && (
                  <dl className="coach-facts" aria-label="Validated schedule facts">
                    {message.facts.map((fact) => (
                      <div key={fact.id}>
                        <dt>{fact.label}</dt>
                        <dd>{displayFactValue(fact.value)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
                {message.responseType === "error" && message.id === latestMessageId && lastStudentMessage && (
                  <button
                    className="coach-inline-action"
                    disabled={session.requestState === "loading"}
                    onClick={() => void requestReply(lastStudentMessage, false)}
                    type="button"
                  >
                    Retry
                  </button>
                )}
              </article>
            ))
          )}

          {session.requestState === "loading" && (
            <div className="coach-thinking" role="status">
              <i /><i /><i /> <span>Checking this request…</span>
            </div>
          )}

          {session.pendingProposal && (
            <article
              aria-label={`Proposed change for ${validatedPendingProposal?.target.displayName ?? ("targetName" in session.pendingProposal ? session.pendingProposal.targetName : "calendar item")}`}
              className="coach-proposal-card"
              ref={proposalRef}
            >
              <div className="coach-proposal-heading">
                <span>Validated change preview</span>
                <strong>
                  {validatedPendingProposal?.target.displayName ?? ("targetName" in session.pendingProposal
                    ? session.pendingProposal.targetName
                    : "Calendar item")}
                </strong>
              </div>
              <dl>
                <div className="wide"><dt>What you requested</dt><dd>{session.pendingProposal.requestedSummary}</dd></div>
                {validatedPendingProposal ? (
                  <>
                    <div>
                      <dt>Current</dt>
                      <dd className="coach-field-list">
                        {validatedPendingProposal.before.map((field) => (
                          <span key={field.label}><b>{field.label}</b>{field.value}</span>
                        ))}
                      </dd>
                    </div>
                    <div>
                      <dt>Proposed</dt>
                      <dd className="coach-field-list">
                        {validatedPendingProposal.after.map((field) => (
                          <span key={field.label}><b>{field.label}</b>{field.value}</span>
                        ))}
                      </dd>
                    </div>
                    <div className="wide">
                      <dt>Validated workload effects</dt>
                      <dd className="coach-impact-list">
                        {validatedPendingProposal.impact.map((metric) => (
                          <span key={metric.id}>
                            <b>{metric.label}</b>
                            {String(metric.before)} → {String(metric.after)}
                          </span>
                        ))}
                      </dd>
                    </div>
                    {validatedPendingProposal.warnings.length > 0 && (
                      <div className="wide coach-warning-list">
                        <dt>Needs attention</dt>
                        <dd>{validatedPendingProposal.warnings.join(" ")}</dd>
                      </div>
                    )}
                  </>
                ) : (
                  <>
                    <div><dt>Current</dt><dd>{"currentValue" in session.pendingProposal ? session.pendingProposal.currentValue : ""}</dd></div>
                    <div><dt>Proposed</dt><dd>{"proposedValue" in session.pendingProposal ? session.pendingProposal.proposedValue : ""}</dd></div>
                    <div className="wide">
                      <dt>Workload effect</dt>
                      <dd>{typeof session.pendingProposal.impact === "string" ? session.pendingProposal.impact : ""}</dd>
                    </div>
                  </>
                )}
              </dl>
            </article>
          )}
          <div ref={messageEndRef} />
        </div>

        {session.pendingProposal && (
          <div className="coach-decision-bar" aria-label="Proposal actions" role="group">
            <span>Review this change</span>
            <div className="coach-proposal-actions">
              <button className="primary-button" onClick={applyPreview} type="button">Apply</button>
              <button className="ghost-button" onClick={editPreview} type="button">Edit</button>
              <button className="coach-cancel-button" onClick={cancelPreview} type="button">Cancel</button>
            </div>
          </div>
        )}

        <footer className="coach-composer-shell">
          <div aria-label="Suggested questions" className="coach-prompt-chips">
            {promptChips.map((prompt) => (
              <button key={prompt} onClick={() => choosePrompt(prompt)} type="button">{prompt}</button>
            ))}
          </div>
          {session.undoOpportunity && (
            <button className="coach-undo-button" onClick={undoPreview} type="button">
              ↶ Undo last change
            </button>
          )}
          <div className="coach-composer">
            <textarea
              aria-label="Message LoadLens Coach"
              disabled={session.requestState === "loading"}
              maxLength={1_000}
              onChange={(event) => onDispatch({ type: "set-draft", draft: event.target.value })}
              onKeyDown={handleComposerKeyDown}
              placeholder="Ask about your schedule or one personal change…"
              ref={composerRef}
              rows={2}
              value={session.draft}
            />
            <button
              aria-label="Send message to LoadLens Coach"
              className="coach-send-button"
              disabled={!session.draft.trim() || session.requestState === "loading"}
              onClick={submit}
              type="button"
            >
              <span aria-hidden="true">↑</span>
            </button>
          </div>
          <small>Enter to send · Shift+Enter for a new line</small>
        </footer>
      </section>
    </div>
  );
}
