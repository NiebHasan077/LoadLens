import { useSyncExternalStore } from "react";

// The AI Notice that the student of this browser agreed to. It is no part of
// the saved week, so a student agrees in every browser they use.

const STORAGE_KEY = "loadlens-ai-notice";

/** For a browser that keeps nothing for the site, where an answer holds until the page is left. */
let agreedHere: string | null = null;

const listeners = new Set<() => void>();

export function agreedNotice() {
  try {
    return agreedHere ?? localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Keeps the notice that the student agreed to, or null for one who turns AI off. */
export function keepAgreedNotice(notice: string | null) {
  agreedHere = null;
  try {
    if (notice) localStorage.setItem(STORAGE_KEY, notice);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    agreedHere = notice;
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // The student can answer in another tab too.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useAgreedNotice() {
  // The server cannot know it, so every page is first drawn without one.
  return useSyncExternalStore(subscribe, agreedNotice, () => null);
}
