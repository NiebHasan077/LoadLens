import {
  useId,
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { groupBy } from "@/lib/loadlens/group-by";
import { WINDOW_HEIGHT } from "./week-layout";

/** Where the student is in a week. */
type Place = {
  /** The element of the day. */
  day: HTMLElement | null;
  /** The item that the Tab key goes to. */
  item: HTMLElement;
  /** How far down the day, in pixels. A long item can begin further up. */
  top: number;
};

/** The items of a week by day. Each day has them in the order of their times. */
function itemsByDay(week: HTMLElement) {
  return groupBy([...week.querySelectorAll<HTMLElement>("[tabindex]")], (item) => item.parentElement);
}

/** The item at this height of a day, or the closest one. Of several it is the one that starts last. */
function itemAt(items: HTMLElement[], top: number) {
  const distance = ({ offsetHeight, offsetTop }: HTMLElement) =>
    Math.max(offsetTop - top, top - (offsetTop + offsetHeight - 1), 0);
  return items.reduce((closest, item) => distance(item) <= distance(closest) ? item : closest);
}

/**
 * The window that a week grid scrolls in. A week has hundreds of items, so it is
 * one stop of the Tab key, at the item where the student was last, and the arrow
 * keys move between the items: up and down in a day, left and right to the same
 * time of another day.
 *
 * Every item has `tabIndex={-1}` and lies in the element of its day, in the order
 * of time. This gives one of them `tabIndex` 0, which React then leaves alone.
 */
export function WeekWindow({ children, className, label }: {
  children: ReactNode;
  className: string;
  label: string;
}) {
  const hintId = useId();
  const weekRef = useRef<HTMLDivElement>(null);
  const placeRef = useRef<Place | null>(null);

  function goTo(place: Place) {
    if (placeRef.current) placeRef.current.item.tabIndex = -1;
    place.item.tabIndex = 0;
    placeRef.current = place;
  }

  // After every render, as the item that the student was at can be gone: then the one in its place follows.
  useLayoutEffect(() => {
    const last = placeRef.current;
    if (!weekRef.current || (last && weekRef.current.contains(last.item))) return;
    const days = itemsByDay(weekRef.current);
    const sameDay = last ? days.get(last.day) : undefined;
    const item = last && sameDay ? itemAt(sameDay, last.top) : [...days.values()][0]?.[0];
    if (item) goTo({ day: item.parentElement, item, top: item.offsetTop });
    else placeRef.current = null;
  });

  function followFocus({ target }: FocusEvent<HTMLElement>) {
    if (target !== placeRef.current?.item) goTo({ day: target.parentElement, item: target, top: target.offsetTop });
  }

  function move(event: KeyboardEvent<HTMLElement>) {
    const place = placeRef.current;
    if (!place || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const days = [...itemsByDay(event.currentTarget).values()];
    const day = days.findIndex((items) => items.includes(place.item));
    const beside = (items: HTMLElement[] | undefined) => items && itemAt(items, place.top);
    let next: HTMLElement | undefined;
    switch (event.key) {
      case "ArrowDown": next = days[day][days[day].indexOf(place.item) + 1]; break;
      case "ArrowUp": next = days[day][days[day].indexOf(place.item) - 1]; break;
      case "ArrowLeft": next = beside(days[day - 1]); break;
      case "ArrowRight": next = beside(days[day + 1]); break;
      default: return;
    }
    // The keys would scroll the window otherwise.
    event.preventDefault();
    if (!next) return;
    const isSideways = next.parentElement !== place.day;
    goTo({ day: next.parentElement, item: next, top: isSideways ? place.top : next.offsetTop });
    next.focus();
  }

  return (
    <div className="week-window">
      <div
        aria-describedby={hintId}
        aria-label={label}
        className={`${className} calendar-scroll-window`}
        onFocus={followFocus}
        onKeyDown={move}
        ref={weekRef}
        role="group"
        style={{ maxHeight: WINDOW_HEIGHT }}
      >
        {children}
      </div>
      <p className="week-keys-hint" id={hintId}>The arrow keys move through the week.</p>
    </div>
  );
}
