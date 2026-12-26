import { useEffect, useState } from "react";
import { roundUpToSlot } from "@/lib/loadlens/scheduling-helpers";

/**
 * The next quarter hour, which is the first that can still be planned. It
 * moves on while the page stays open.
 */
export function useNextSlot() {
  const [nextSlot, setNextSlot] = useState(() => roundUpToSlot(Date.now()));
  useEffect(() => {
    const timer = window.setInterval(() => setNextSlot(roundUpToSlot(Date.now())), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return nextSlot;
}
