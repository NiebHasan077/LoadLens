import { useEffect, useRef } from "react";

/** Gives the signal for the requests of a component, which ends them once it is gone. */
export function useRequestSignal() {
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    const shown = new AbortController();
    controller.current = shown;
    return () => shown.abort();
  }, []);
  return () => controller.current?.signal;
}
