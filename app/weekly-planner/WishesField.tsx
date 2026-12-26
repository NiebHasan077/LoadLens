import { useEffect, useEffectEvent, useId, useState } from "react";
import { flushSync } from "react-dom";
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
 * pauses or leaves it, as they do to press any button, or leaves the page.
 */
export function WishesField({ isWaiting, onChange, onPlan, value }: {
  isWaiting: boolean;
  onChange: (wishes: string) => void;
  /** Does nothing while an AI plan is on its way. */
  onPlan: () => void;
  value: string;
}) {
  const { isAvailable } = useAiConsent();
  const [isWritten] = useState(value !== "");
  const [typed, setTyped] = useState<string | null>(null);
  const hintId = useId();
  const text = typed ?? value;

  const handOver = useEffectEvent(() => {
    if (typed === null) return;
    onChange(typed);
    setTyped(null);
  });

  useEffect(() => {
    if (typed === null) return;
    const pause = setTimeout(() => handOver(), PAUSE_MS);
    return () => clearTimeout(pause);
  }, [typed]);

  useEffect(() => {
    // The planner saves when the document hears this (usePlannerPersistence). The window hears it first.
    const followVisibility = () => {
      if (document.visibilityState === "hidden") flushSync(() => handOver());
    };
    window.addEventListener("visibilitychange", followVisibility, { capture: true });
    return () => window.removeEventListener("visibilitychange", followVisibility, { capture: true });
  }, []);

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
      <button
        // While the AI works it only looks turned off, so that it keeps the keyboard focus.
        aria-disabled={isWaiting}
        className="ghost-button"
        disabled={text.trim() === ""}
        onClick={onPlan}
        type="button"
      >
        Plan with these wishes
      </button>
    </details>
  );
}
