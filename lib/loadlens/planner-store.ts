import {
  clearPlannerState,
  loadPlannerState,
  savePlannerState,
  type PersistenceStatus,
  type PlannerStateScope,
  type Revision,
} from "./persistence.ts";

/** How long a planner waits for more changes before it saves. */
const SAVE_DELAY_MS = 350;

// What this page puts in the revision of each save. The name is made with the
// first one, because a Worker refuses random values while a module loads.
let pageName = "";
let savesSent = 0;

function latestRevision(): Revision {
  pageName ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
  return { page: pageName, save: savesSent };
}

/**
 * One planner's stored state, as one open page sees it. Every save says which
 * stored save it replaces, and the server refuses it when another page has
 * saved since. The page is outdated then and saves nothing more, so it cannot
 * put its old state over the newer one.
 *
 * `initial` is what the planner shows when nothing is stored. It is not saved
 * until it changes, so a page that only looks stores nothing.
 */
export function plannerStore<T>({ initial, onStatus, scope }: {
  initial: T;
  onStatus: (status: PersistenceStatus) => void;
  scope: PlannerStateScope;
}) {
  /** The state that needs no save, as JSON. Null from sending a save until it is known to be stored. */
  let settled: string | null = JSON.stringify(initial);
  /** The last save this page knows to be stored: its own, or the one it loaded. */
  let replaces: Revision | null = null;
  let lastSent: Revision | null = null;
  let current = initial;
  let hasLoaded = false;
  let savesChanges = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onTheWay: Promise<unknown> = Promise.resolve();

  async function send(state: T) {
    const content = JSON.stringify(state);
    if (content === settled) return;
    settled = null;
    savesSent += 1;
    const revision = latestRevision();
    lastSent = revision;
    onStatus("saving");
    const result = await savePlannerState(scope, state, { replaces, revision }).catch(() => "error" as const);
    if (result === "done") replaces = revision;
    // Once a later save is on its way, only the answer to that one counts.
    if (lastSent !== revision) return;
    if (result === "done") settled = content;
    if (result === "outdated") savesChanges = false;
    onStatus(result === "done" ? "saved" : result);
  }

  /** Saves the state in a moment, unless this is called again before. Returns a way to cancel. */
  function save(state: T) {
    const cancel = () => clearTimeout(timer);
    cancel();
    current = state;
    if (savesChanges) {
      timer = setTimeout(() => {
        onTheWay = Promise.all([onTheWay, send(state)]);
      }, SAVE_DELAY_MS);
    }
    return cancel;
  }

  /**
   * Loads the stored state and passes it to `show`, or null when there is none.
   * When it does not load, or `show` throws, nothing is saved from then on,
   * since a save would put what the planner shows instead over it.
   */
  async function load(show: (state: T | null) => void) {
    try {
      const stored = await loadPlannerState<T>(scope);
      show(stored.state);
      replaces = stored.revision;
      if (stored.state !== null) settled = JSON.stringify(stored.state);
      hasLoaded = true;
      savesChanges = true;
      onStatus("saved");
    } catch {
      onStatus("load-failed");
    }
  }

  /**
   * Deletes the stored state and returns whether it is gone. A change that is
   * still waiting is not saved, and a save on its way arrives first, so
   * neither can bring the state back. After a failed load this deletes
   * whatever is stored, as the way out of a load that keeps failing.
   */
  async function reset() {
    const savedChanges = savesChanges;
    savesChanges = false;
    clearTimeout(timer);
    onStatus("saving");
    await onTheWay;
    const basis = hasLoaded ? { replaces, revision: latestRevision() } : null;
    const result = await clearPlannerState(scope, basis).catch(() => "error" as const);
    if (result === "error") {
      onStatus(hasLoaded ? "error" : "load-failed");
      savesChanges = savedChanges;
      save(current);
    } else if (result === "outdated") {
      onStatus("outdated");
    }
    return result === "done";
  }

  return { load, reset, save };
}
