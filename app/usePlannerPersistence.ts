import { useEffect, useEffectEvent, useState } from "react";
import {
  clearPlannerState,
  loadPlannerState,
  savePlannerState,
  type PersistenceStatus,
} from "@/lib/loadlens/persistence";

const SAVE_DELAY_MS = 350;

/**
 * Loads a planner's saved state once, hands it to `restore` when
 * `isSnapshot` accepts it, and from then on saves `snapshot` 350 ms after it
 * last changed. Build `snapshot` with useMemo so that it keeps its identity
 * until its contents change; a new object on every render would restart the
 * save timer each time.
 */
export function usePlannerPersistence<T>({
  isSnapshot,
  restore,
  scope,
  snapshot,
}: {
  isSnapshot: (value: unknown) => value is T;
  restore: (saved: T) => void;
  scope: "weekly" | "courses";
  snapshot: T;
}) {
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<PersistenceStatus>("loading");
  const restoreSaved = useEffectEvent((saved: unknown) => {
    if (isSnapshot(saved)) restore(saved);
  });

  useEffect(() => {
    let cancelled = false;

    async function restoreSavedState() {
      try {
        const saved = await loadPlannerState<T>(scope);
        if (cancelled) return;
        restoreSaved(saved);
        setStatus("saved");
      } catch {
        if (cancelled) return;
        setStatus("error");
      } finally {
        if (!cancelled) setReady(true);
      }
    }

    restoreSavedState();
    return () => {
      cancelled = true;
    };
  }, [scope]);

  useEffect(() => {
    if (!ready) return;
    const timeout = window.setTimeout(() => {
      setStatus("saving");
      savePlannerState(scope, snapshot)
        .then(() => setStatus("saved"))
        .catch(() => setStatus("error"));
    }, SAVE_DELAY_MS);
    return () => window.clearTimeout(timeout);
  }, [ready, scope, snapshot]);

  /** Deletes the saved state and reloads the page, which starts from the sample data. */
  async function reset() {
    try {
      setStatus("saving");
      await clearPlannerState(scope);
      window.location.reload();
    } catch {
      setStatus("error");
    }
  }

  return { ready, reset, status };
}
