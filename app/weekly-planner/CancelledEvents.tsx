import { dayAndTimes } from "@/lib/loadlens/calendar-display";
import type { FixedEvent } from "@/lib/loadlens/types";

/** The classes and work shifts that do not take place in the week on screen. One press puts each of them back. */
export function CancelledEvents({
  events,
  isNextWeek,
  onPutBack,
  timeZone,
}: {
  events: FixedEvent[];
  isNextWeek: boolean;
  onPutBack: (id: string) => void;
  timeZone: string;
}) {
  if (events.length === 0) return null;
  const inOrder = [...events].sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));
  return (
    <section aria-labelledby="cancelled-title" className="choice-rows" tabIndex={-1}>
      <h3 id="cancelled-title">Canceled {isNextWeek ? "next" : "this"} week</h3>
      <ul>
        {inOrder.map((event) => {
          const name = `${event.title}, ${dayAndTimes(event, timeZone)}`;
          return (
            <li key={event.id}>
              <span>{name}</span>
              <button
                aria-label={`Put it back: ${name}`}
                className="ghost-button"
                onClick={() => onPutBack(event.id)}
                type="button"
              >
                Put it back
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
