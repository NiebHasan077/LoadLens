import { useEffect, useState } from "react";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";

/** When a wait begins to feel long, and the student is told how long it can last. */
const LONG_WAIT_SECONDS = 10;

function useSecondsSince(moment: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  return Math.max(0, Math.floor((now - moment) / 1_000));
}

/**
 * Stands where the Coach's answer will be: how long the student has waited, and
 * a way to take the question back. An answer comes as a whole, because LoadLens
 * checks it before it shows any of it.
 */
export function CoachWaiting({ askedAt, onStop }: { askedAt: number; onStop: () => void }) {
  const seconds = useSecondsSince(askedAt);
  return (
    <div className="coach-waiting">
      <span aria-hidden="true" className="coach-waiting-dots"><i /><i /><i /></span>
      <span>
        {seconds < LONG_WAIT_SECONDS
          ? "Working on your question…"
          : `Still working. An answer takes ${browserWaitMs("coach") / 1_000} seconds at most.`}
      </span>
      {/* Left out for a screen reader, which would read every second. */}
      <span aria-hidden="true" className="coach-waiting-time">{seconds} s</span>
      <button className="coach-inline-action" onClick={onStop} type="button">Stop</button>
    </div>
  );
}
