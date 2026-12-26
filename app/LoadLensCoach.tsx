"use client";

import { useEffect, useRef, type RefObject } from "react";
import { CoachComposer } from "./coach/CoachComposer";
import { CoachMessages } from "./coach/CoachMessages";
import { useCoachConversation, type CoachConversation } from "./coach/useCoachConversation";

/**
 * Keeps the keyboard inside the drawer while it is open, and the page behind it
 * still. The student begins in the composer, and Escape closes the drawer.
 */
function useDrawer(
  drawerRef: RefObject<HTMLElement | null>,
  composerRef: RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  useEffect(() => {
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
  }, [composerRef, drawerRef, onClose]);
}

type CoachProps = CoachConversation & { onClose: () => void };

function CoachDrawer({ onClose, ...conversation }: CoachProps) {
  const { onDispatch, planner, session } = conversation;
  const { pendingProposal: proposal, selectedTarget, undoOpportunity: undo } = session;
  const {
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
  } = useCoachConversation(conversation);
  const drawerRef = useRef<HTMLElement>(null);
  useDrawer(drawerRef, composerRef, onClose);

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

        {selectedTarget && (
          <div className="coach-selected-target" aria-label={`Discussing ${selectedTarget.name}`}>
            <span>Discussing: <strong>{selectedTarget.name}</strong></span>
            <button aria-label={`Stop discussing ${selectedTarget.name}`} onClick={stopDiscussing} type="button">×</button>
          </div>
        )}

        <CoachMessages onAskAgain={askAgain} onStop={stop} ref={messagesRef} session={session} />

        {proposal && (
          <div className="coach-decision-bar" aria-label="Proposal actions" role="group">
            <span>Review this change</span>
            <div className="coach-proposal-actions">
              <button className="primary-button" onClick={() => applyProposal(proposal)} type="button">Apply</button>
              <button className="ghost-button" onClick={() => editProposal(proposal)} type="button">Edit</button>
              <button className="coach-cancel-button" onClick={cancelProposal} type="button">Cancel</button>
            </div>
          </div>
        )}

        <CoachComposer
          draft={session.draft}
          isWaiting={session.request !== null}
          onChoosePrompt={choosePrompt}
          onDraftChange={(draft) => onDispatch({ type: "set-draft", draft })}
          onSend={() => void ask(session.draft)}
          onUndo={undo && (() => undoLastChange(undo))}
          ref={composerRef}
        />
      </section>
    </div>
  );
}

/** The LoadLens Coach of a planner. A question goes on while its drawer is closed. */
export function LoadLensCoach({ isOpen, ...props }: CoachProps & { isOpen: boolean }) {
  return isOpen ? <CoachDrawer {...props} /> : null;
}
