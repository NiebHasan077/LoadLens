import { useEffect, useEffectEvent, useState } from "react";
import type { PersistenceStatus, PlannerStateScope } from "@/lib/loadlens/persistence";
import { plannerStore } from "@/lib/loadlens/planner-store";

/**
 * Loads a planner's saved state once, hands it to `restore` when
 * `isSnapshot` accepts it, and from then on saves `snapshot` shortly after it
 * changes. Build `snapshot` with useMemo so that it keeps its identity until
 * its contents change; a new object on every render would restart the save
 * timer each time. The first `snapshot` must be the state the planner starts
 * with, which is saved only once it changes.
 *
 * When the load fails, the planner keeps the state it started with and
 * nothing is saved, since a save would put that over the student's saved state.
 * The next load tries again: a reload, or for the course draft, opening the
 * Course Planner again, which mounts it afresh. `ready` still turns true,
 * because the planner waits on it for the load to finish, not to succeed.
 *
 * When the status is "outdated", another page has saved since. Offer a reload,
 * which shows the newer state, in place of `reset`.
 */
export function usePlannerPersistence<T>({
  isSnapshot,
  restore,
  scope,
  snapshot,
}: {
  isSnapshot: (value: unknown) => value is T;
  restore: (saved: T) => void;
  scope: PlannerStateScope;
  snapshot: T;
}) {
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<PersistenceStatus>("loading");
  const [store] = useState(() => plannerStore({ initial: snapshot, onStatus: setStatus, scope }));
  const restoreSaved = useEffectEvent((saved: unknown) => {
    if (isSnapshot(saved)) restore(saved);
  });

  useEffect(() => {
    let cancelled = false;
    async function restoreSavedState() {
      await store.load((saved) => {
        if (!cancelled) restoreSaved(saved);
      });
      if (!cancelled) setReady(true);
    }

    restoreSavedState();
    return () => {
      cancelled = true;
    };
  }, [store]);

  useEffect(() => (ready ? store.save(snapshot) : undefined), [ready, snapshot, store]);

  /** Deletes the saved state and reloads the page, which then starts afresh. */
  async function reset() {
    if (await store.reset()) window.location.reload();
  }

  return { ready, reset, status };
}
