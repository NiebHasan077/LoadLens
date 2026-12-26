import { useSyncExternalStore } from "react";

/**
 * A word or two that the browser keeps for LoadLens, such as the AI Notice that
 * the student agreed to. It is no part of the saved week, so each browser of a
 * student has its own.
 */
export function browserValue(key: string) {
  /** For a browser that keeps nothing for the site, where the value lasts until the page is left. */
  let keptHere: string | null = null;
  const listeners = new Set<() => void>();

  return {
    read() {
      try {
        return keptHere ?? localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    /** Null forgets it. */
    keep(value: string | null) {
      keptHere = null;
      try {
        if (value) localStorage.setItem(key, value);
        else localStorage.removeItem(key);
      } catch {
        keptHere = value;
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      // Another tab can change it too.
      window.addEventListener("storage", listener);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", listener);
      };
    },
  };
}

export function useBrowserValue({ read, subscribe }: ReturnType<typeof browserValue>) {
  // The server cannot know it, so every page is first drawn without it.
  return useSyncExternalStore(subscribe, read, () => null);
}
