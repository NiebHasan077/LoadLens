import {
  clearPlannerState,
  isPlannerStateScope,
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

/** A state, whose it is, and the save that is stored: what a load finds, or what a save could not bring to the server. */
type Known = { owner: string; revision: Revision | null; state: unknown };

/**
 * What becomes of the saves of this page: the state that has not reached the
 * server, or null. Only then is it known what is stored, also for a planner that
 * is closed and opened again meanwhile. That one gets a store of its own, which
 * goes on from what was left behind.
 */
const onTheWay: Partial<Record<PlannerStateScope, Promise<Known | null>>> = {};

/** What `saveAll` asks of the last store of each planner of this page, also of one that is closed. */
const stores: Partial<Record<PlannerStateScope, { holdsUnsaved: () => boolean; saveNow: () => void }>> = {};

/**
 * The latest load of this page. A browser that is new here gets its owner cookie
 * with the answer to its first one, so a second that did not wait for that would
 * make it two owners.
 */
let lastLoad: Promise<unknown> = Promise.resolve();

async function loadInTurn(scope: PlannerStateScope): Promise<Known> {
  const loading = lastLoad.then(() => loadPlannerState<unknown>(scope));
  lastLoad = loading.catch(() => undefined);
  const { isReadable, ...known } = await loading;
  if (!isReadable) throw new Error("Another version of LoadLens saved this state.");
  return known;
}

/**
 * Saves at once what the planners of this page still hold back. Once the server
 * has answered, it returns the planners with changes that are still not saved.
 * For a student who signs out, after which nothing more reaches the account.
 */
export async function saveAll() {
  Object.values(stores).forEach(({ saveNow }) => saveNow());
  await Promise.all(Object.values(onTheWay));
  return Object.keys(stores).filter(isPlannerStateScope).filter((scope) => stores[scope]?.holdsUnsaved());
}

function latestRevision(): Revision {
  pageName ||= Array.from(crypto.getRandomValues(new Uint32Array(4)), (part) => part.toString(36)).join("-");
  return { page: pageName, save: savesSent };
}

function isSameSave(one: Revision | null, other: Revision | null) {
  return one?.page === other?.page && one?.save === other?.save;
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
  /** Whose state it is, as the server marks them. Empty until a load succeeds. */
  let owner = "";
  let lastSent: Revision | null = null;
  let current = initial;
  let savesChanges = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** Returns the state when it did not reach the server. */
  async function send(state: T, content: string, isLeaving: boolean): Promise<Known | null> {
    settled = null;
    savesSent += 1;
    const revision = latestRevision();
    lastSent = revision;
    onStatus("saving");
    const result = await savePlannerState(scope, state, { owner, replaces, revision }, { isLeaving })
      .catch(() => "error" as const);
    if (result === "done") replaces = revision;
    const unsaved = result === "error" ? { owner, revision: replaces, state } : null;
    // Once a later save is on its way, only the answer to that one counts.
    if (lastSent !== revision) return unsaved;
    if (result === "done") settled = content;
    // A reset or a look has taken over, and has its own say on how things stand.
    if (!savesChanges) return unsaved;
    if (result === "outdated") savesChanges = false;
    onStatus(result === "done" ? "saved" : result);
    return unsaved;
  }

  /** Saves the current state at once, unless it is stored already. */
  function saveNow(isLeaving = false) {
    clearTimeout(timer);
    if (!savesChanges) return;
    const content = JSON.stringify(current);
    if (content === settled) return;
    onTheWay[scope] = Promise.all([send(current, content, isLeaving), onTheWay[scope]])
      .then(([unsaved]) => unsaved);
  }

  /** Whether the planner shows something that is not stored, also when nothing is saved any more. */
  function holdsUnsaved() {
    return JSON.stringify(current) !== settled;
  }

  /** Takes the state that the planner shows now, and saves it in a moment, unless it changes again before. */
  function save(state: T) {
    clearTimeout(timer);
    current = state;
    if (savesChanges) timer = setTimeout(() => saveNow(), SAVE_DELAY_MS);
  }

  /**
   * The student leaves the planner or its page, which may never run again. So
   * this saves at once what waits, and again what is on its way, since a
   * browser drops the requests of a page that closes.
   */
  function leave() {
    saveNow(true);
  }

  /**
   * The student is back on the page, or the network is back. What has not
   * arrived is sent again. If nothing is left to save, another page may have
   * saved meanwhile, and the student learns it now, before they change anything
   * here. A look that fails says nothing, and the next save finds out.
   */
  async function comeBack() {
    await onTheWay[scope];
    if (!savesChanges) return;
    if (holdsUnsaved()) {
      saveNow();
      return;
    }
    const known = replaces;
    const stored = await loadPlannerState<T>(scope).catch(() => null);
    if (!stored || !savesChanges) return;
    // This page can have saved again since it began to look.
    const isKnown = isSameSave(stored.revision, known) || stored.revision?.page === pageName;
    if (isKnown && stored.owner === owner) return;
    savesChanges = false;
    onStatus("outdated");
  }

  /**
   * Loads the stored state and passes it to `show`, or null when there is none.
   * When it does not load, this version of LoadLens cannot read it, or `show`
   * throws, nothing is saved from then on, since a save would put what the
   * planner shows instead over it.
   *
   * When the planner was closed with changes that did not reach the server, it
   * shows those instead, and sends them again.
   */
  async function load(show: (state: T | null) => void) {
    stores[scope] = { holdsUnsaved, saveNow };
    try {
      const unsaved = await onTheWay[scope];
      const known = unsaved ?? await loadInTurn(scope);
      const state = known.state as T | null;
      show(state);
      owner = known.owner;
      replaces = known.revision;
      if (state !== null) {
        current = state;
        settled = unsaved ? null : JSON.stringify(state);
      }
      savesChanges = true;
      if (unsaved) saveNow();
      else onStatus("saved");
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
    await onTheWay[scope];
    const hasLoaded = owner !== "";
    const basis = hasLoaded ? { owner, replaces, revision: latestRevision() } : null;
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

  return { comeBack, leave, load, reset, save };
}
