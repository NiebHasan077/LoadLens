import type { KeyboardEvent, Ref } from "react";

const PROMPTS = [
  "What is my busiest day?",
  "What do I have on Friday?",
  "Move this task",
  "Explain this conflict",
];

/** Where the student writes to the Coach, with some questions to begin with and the way back from its last change. */
export function CoachComposer({ draft, isWaiting, onChoosePrompt, onDraftChange, onSend, onUndo, ref }: {
  draft: string;
  /** Whether the Coach still works on a question. The next one can be written meanwhile, but not sent. */
  isWaiting: boolean;
  onChoosePrompt: (prompt: string) => void;
  onDraftChange: (draft: string) => void;
  onSend: () => void;
  /** Null when there is no change to undo. */
  onUndo: (() => void) | null;
  ref: Ref<HTMLTextAreaElement>;
}) {
  function sendOnEnter(event: KeyboardEvent<HTMLTextAreaElement>) {
    // An input method, as for Chinese or Japanese, ends a word with Enter too.
    // Safari reports that key as 229 once the word has ended.
    const isComposing = event.nativeEvent.isComposing || event.keyCode === 229;
    if (event.key === "Enter" && !event.shiftKey && !isComposing) {
      event.preventDefault();
      onSend();
    }
  }

  return (
    <footer className="coach-composer-shell">
      <div aria-label="Suggested questions" className="coach-prompt-chips">
        {PROMPTS.map((prompt) => (
          <button key={prompt} onClick={() => onChoosePrompt(prompt)} type="button">{prompt}</button>
        ))}
      </div>
      {onUndo && (
        <button className="coach-undo-button" onClick={onUndo} type="button">↶ Undo last change</button>
      )}
      <div className="coach-composer">
        <textarea
          aria-label="Message LoadLens Coach"
          maxLength={1_000}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={sendOnEnter}
          placeholder="Ask about your schedule or one personal change…"
          ref={ref}
          rows={2}
          value={draft}
        />
        <button
          // Not `disabled`, which would take the focus from a student who has just pressed it.
          aria-disabled={isWaiting || draft.trim() === ""}
          aria-label="Send message to LoadLens Coach"
          className="coach-send-button"
          onClick={onSend}
          type="button"
        >
          <span aria-hidden="true">↑</span>
        </button>
      </div>
      <small>
        {isWaiting
          ? "You can send your next message once this answer is here."
          : "Enter to send · Shift+Enter for a new line"}
      </small>
    </footer>
  );
}
