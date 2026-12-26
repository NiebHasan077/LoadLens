import { useEffect, useRef, type Ref } from "react";
import type { CoachRequest, CoachSession, CoachSessionMessage } from "@/lib/loadlens/coach-session";
import { CoachProposalCard } from "./CoachProposalCard";
import { CoachWaiting } from "./CoachWaiting";

function displayFactValue(value: string | number | string[] | number[]) {
  return Array.isArray(value) ? value.join(", ") || "None" : String(value);
}

function Message({ message, onRetry }: {
  message: CoachSessionMessage;
  /** Null when asking again is no use, or not possible now. */
  onRetry: (() => void) | null;
}) {
  return (
    <article
      className={`coach-message ${message.role} ${message.responseType ?? "student-note"}`}
      data-response-type={message.responseType ?? undefined}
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
      {onRetry && (
        <button className="coach-inline-action" onClick={onRetry} type="button">Retry</button>
      )}
    </article>
  );
}

/** The talk so far. The newest message is in view, or the proposal that the student has to decide on. */
export function CoachMessages({ onAskAgain, onStop, ref, session }: {
  onAskAgain: (question: string) => void;
  onStop: (request: CoachRequest) => void;
  ref: Ref<HTMLDivElement>;
  session: CoachSession;
}) {
  const { messages, pendingProposal: proposal, request } = session;
  const endRef = useRef<HTMLDivElement>(null);
  const proposalRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (proposal) proposalRef.current?.scrollIntoView({ block: "start" });
    else endRef.current?.scrollIntoView({ block: "nearest" });
  }, [messages, proposal, request]);

  const lastQuestion = messages.findLast(({ role }) => role === "student")?.text;
  const latest = messages.at(-1);

  return (
    <div
      aria-label="LoadLens Coach messages"
      aria-live="polite"
      className="coach-messages"
      ref={ref}
      role="log"
      // Lets the keyboard scroll it, and takes the focus of a button in it that goes away.
      tabIndex={0}
    >
      {messages.length === 0 ? (
        <div className="coach-welcome">
          <span className="coach-welcome-sticker" aria-hidden="true">✦</span>
          <h3>Make one planning question simpler.</h3>
          <p>Ask about workload or describe one personal schedule change. The connected Coach will always validate before showing Apply.</p>
        </div>
      ) : (
        messages.map((message) => (
          <Message
            key={message.id}
            message={message}
            onRetry={message.canRetry && message === latest && lastQuestion && !request
              ? () => onAskAgain(lastQuestion)
              : null}
          />
        ))
      )}
      {request && <CoachWaiting askedAt={request.askedAt} onStop={() => onStop(request)} />}
      {proposal && <CoachProposalCard proposal={proposal} ref={proposalRef} />}
      <div ref={endRef} />
    </div>
  );
}
