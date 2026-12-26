import { useEffect } from "react";

/** What can take the focus for a part of the page: the part itself, or the item of a week that the Tab key goes to. */
function placeIn(part: HTMLElement) {
  if (!part.isConnected) return null;
  if (part.hasAttribute("tabindex")) return part;
  return part.matches(".calendar-scroll-window") ? part.querySelector<HTMLElement>('[tabindex="0"]') : null;
}

/**
 * What a student presses can go away with what it does, as a card that has been
 * dealt with. The browser then drops the keyboard focus, and a screen reader starts
 * again at the top of the page. This lets the focus go on from the closest part
 * around it that is still there and can take it, or else from the title of the page.
 *
 * A part can take it when it has `tabIndex={-1}` and a name. A change that has a
 * better place for the focus moves it there itself, before this looks.
 */
export function useFocusKeeper() {
  useEffect(() => {
    /** What had the focus last, and every part around it, from the inside out. */
    let around: HTMLElement[] = [];
    function remember({ target }: FocusEvent) {
      around = [];
      for (let part = target instanceof HTMLElement ? target : null; part; part = part.parentElement) {
        around.push(part);
      }
    }
    function keep() {
      if (document.activeElement !== document.body || around.length === 0 || around[0].isConnected) return;
      const place = around.map(placeIn).find((found) => found !== null)
        ?? document.querySelector<HTMLElement>("h1[tabindex]");
      place?.focus({ preventScroll: true });
    }
    const observer = new MutationObserver(keep);
    document.addEventListener("focusin", remember);
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      document.removeEventListener("focusin", remember);
      observer.disconnect();
    };
  }, []);
}
