import { useEffect, useId, useState } from "react";
import { LONGEST_WISHES } from "@/lib/loadlens/wishes";
import { useAiConsent } from "../AiConsent";
import { WISHES_HINT } from "./plan-text";

/** How long a student stops typing before the planner takes the words, in milliseconds. */
const PAUSE_MS = 400;

/**
 * What the student would like of a week's plan, in their own words. Only an AI
 * can read them, so without one there is no field. It starts folded away
 * unless something is written in it.
 *
 * The planner shows the whole week again for new words, which takes a slow
 * phone a fifth of a second. So the field keeps what is typed until the student
 * pauses or leaves it, as they do to press any button.
 */
export function WishesField({ isWaiting, onChange, onPlan, value }: {
  isWaiting: boolean;
  onChange: (wishes: string) => void;
  onPlan: () => void;
  value: string;
}) {
  const { isAvailable } = useAiConsent();
  const [isWritten] = useState(value !== "");
  const [typed, setTyped] = useState<string | null>(null);
  const hintId = useId();
  const text = typed ?? value;

  useEffect(() => {
    if (typed === null) return;
    const pause = setTimeout(() => {
      onChange(typed);
      setTyped(null);
    }, PAUSE_MS);
    return () => clearTimeout(pause);
  }, [onChange, typed]);

  if (!isAvailable) return null;
  return (
    <details className="plan-wishes" open={isWritten}>
      <summary>Your wishes for the plan</summary>
      <label>
        What would you like from your plan?
        <textarea
          aria-describedby={hintId}
          maxLength={LONGEST_WISHES}
          onBlur={() => {
            onChange(text);
            setTyped(null);
          }}
          onChange={({ target }) => setTyped(target.value)}
          rows={2}
          value={text}
        />
      </label>
      <p id={hintId}>{WISHES_HINT}</p>
      {/* While the AI works it only looks turned off, so that it keeps the keyboard focus. */}
      <button
        aria-disabled={isWaiting}
        className="ghost-button"
        disabled={text.trim() === ""}
        onClick={() => {
          if (!isWaiting) onPlan();
        }}
        type="button"
      >
        Plan with these wishes
      </button>
    </details>
  );
}
