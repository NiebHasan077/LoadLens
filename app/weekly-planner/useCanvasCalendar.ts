import { useMemo, useSyncExternalStore } from "react";
import { decidedAfter, type Offer } from "@/lib/loadlens/calendar-import";
import { keptCanvasCalendar, type CanvasCalendar } from "@/lib/loadlens/canvas-link";

// Whoever has the link to a student's Canvas calendar can read it, so the link
// stays in this browser. It is no part of the saved week, and only a request
// for the calendar (request-canvas-calendar.ts) takes it to the server.

const STORAGE_KEY = "loadlens-canvas";

const listeners = new Set<() => void>();

function keptText() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function keep(calendar: CanvasCalendar | null) {
  try {
    if (calendar) localStorage.setItem(STORAGE_KEY, JSON.stringify(calendar));
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    // This browser keeps nothing for the site, so each update needs the link.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  // Another tab can connect a calendar too, or disconnect this one.
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** Keeps the link to a calendar that could be read. */
export function connectCanvas(url: string) {
  const kept = keptCanvasCalendar(keptText());
  if (kept?.url !== url) keep({ url, decided: [] });
}

export function disconnectCanvas() {
  keep(null);
}

/** Remembers which of these offers the student takes or leaves out. */
export function rememberDecisions(offers: readonly Offer[]) {
  const kept = keptCanvasCalendar(keptText());
  if (kept) keep({ ...kept, decided: decidedAfter(kept.decided, offers, Date.now()) });
}

/** For a student who starts their week over, and with it the choice of what enters it. */
export function forgetDecisions() {
  const kept = keptCanvasCalendar(keptText());
  if (kept) keep({ ...kept, decided: [] });
}

/** The Canvas calendar that this browser is connected to, or null. */
export function useCanvasCalendar(): CanvasCalendar | null {
  // The server cannot know it, so every page is first drawn without one.
  const text = useSyncExternalStore(subscribe, keptText, () => null);
  return useMemo(() => keptCanvasCalendar(text), [text]);
}
