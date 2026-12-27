import { useEffect, useEffectEvent, useState } from "react";
import type { PersistenceStatus, PlannerStateScope } from "@/lib/loadlens/persistence";
import { plannerStore } from "@/lib/loadlens/planner-store";
import { useOpening } from "./Opening";

/**
 * Loads a planner's saved state once, hands it to `restore`, and from then on
 * saves `snapshot` shortly after it changes, and at once when the student
 * leaves the planner or its page. Build
 * `snapshot` with useMemo so that it keeps its identity until its contents
 * change; a new object on every render would restart the save timer each time.
 * The first `snapshot` must be the state the planner starts with, which is
 * saved only once it changes.
 *
 * When the load fails, or finds what `isSnapshot` rejects, the planner keeps the
 * state it started with and nothing is saved, since a save would put that over
 * the student's saved state.
 * The next load tries again: a reload, or for the course draft, opening the
 * Course Planner again, which mounts it afresh. `ready` still turns true,
 * because the planner waits on it for the load to finish, not to succeed.
 *
 * Until `ready`, show nothing that the student could change. The saved state
 * takes the place of whatever the planner holds then. `ready` also waits for the
 * page to learn whose account is open and whether there is an AI, since every
 * planner shows both.
 *
 * When the status is "outdated", another page has saved since. The student
 * learns it when they come back to this one, or at their next change. Offer a
 * reload, which shows the newer state, in place of `reset`.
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
  const [isLoaded, setIsLoaded] = useState(false);
  const [status, setStatus] = useState<PersistenceStatus>("loading");
  const isAnswered = useOpening() !== undefined;
  const ready = isLoaded && isAnswered;
  const [store] = useState(() => plannerStore({ initial: snapshot, onStatus: setStatus, scope }));
  const restoreSaved = useEffectEvent((saved: unknown) => {
    if (saved === null) return;
    if (!isSnapshot(saved)) throw new Error("The saved state is not one of this planner.");
    restore(saved);
  });

  useEffect(() => {
    let cancelled = false;
    async function restoreSavedState() {
      await store.load((saved) => {
        if (!cancelled) restoreSaved(saved);
      });
      if (!cancelled) setIsLoaded(true);
    }

    const comeBack = () => void store.comeBack();
    /** A page is hidden behind another tab or app, and also just before it closes. */
    const followVisibility = () => {
      if (document.visibilityState === "hidden") store.leave();
      else comeBack();
    };

    restoreSavedState();
    document.addEventListener("visibilitychange", followVisibility);
    // A laptop that wakes up shows its page before it has a network.
    window.addEventListener("online", comeBack);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", followVisibility);
      window.removeEventListener("online", comeBack);
      store.leave();
    };
  }, [store]);

  useEffect(() => {
    if (isLoaded) store.save(snapshot);
  }, [isLoaded, snapshot, store]);

  /** Deletes the saved state and reloads the page, which then starts afresh. */
  async function reset() {
    if (await store.reset()) window.location.reload();
  }

  return { ready, reset, status: ready ? status : "loading" as const };
}
