import { useSyncExternalStore } from "react";

export type WorkspaceView = "week" | "courses";

const STORAGE_KEY = "loadlens-view";

const listeners = new Set<() => void>();
let view: WorkspaceView | null = null;

/** What this tab showed last or, in a new tab, what any tab of this browser did. */
function currentView(): WorkspaceView {
  if (view === null) {
    view = "week";
    try {
      const last = sessionStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(STORAGE_KEY);
      if (last === "courses") view = last;
      // From now on a reload keeps this tab's own, whatever other tabs switch to.
      sessionStorage.setItem(STORAGE_KEY, view);
    } catch {
      // This browser keeps nothing for the site, so every page opens on the week.
    }
  }
  return view;
}

function showView(next: WorkspaceView) {
  view = next;
  try {
    sessionStorage.setItem(STORAGE_KEY, next);
    localStorage.setItem(STORAGE_KEY, next);
  } catch {
    // The switch still works, and is forgotten with the page.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Which planner this tab shows, and a way to switch. The browser remembers it,
 * not the saved week: a student who only looks at the other planner has not
 * changed their week, and two tabs can show one planner each.
 */
export function useWorkspaceView() {
  // The server cannot know it, so every page is first drawn with the week.
  return [useSyncExternalStore(subscribe, currentView, () => "week" as const), showView] as const;
}
