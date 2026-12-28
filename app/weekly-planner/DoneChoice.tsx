import { useState } from "react";
import { formatDuration } from "@/lib/loadlens/calendar-display";
import { SLOT_MINUTES } from "@/lib/loadlens/scheduling-helpers";

/**
 * Lets a student correct work that counts as done: one press says that they did
 * none of it, and a choice says how much. `onChoose` gets the minutes that they
 * did. While the work goes on, `possible` is how much of it can be done by now.
 * In a list of tasks, `title` tells the choices apart.
 */
export function DoneChoice({
  minutes,
  onChoose,
  possible = minutes,
  title,
}: {
  minutes: number;
  onChoose: (doneMinutes: number) => void;
  possible?: number;
  title?: string;
}) {
  const [done, setDone] = useState(0);
  const parts: number[] = [];
  for (let part = SLOT_MINUTES; part < minutes && part <= possible; part += SLOT_MINUTES) parts.push(part);
  const nameOf = (words: string) => title && `${words}: ${title}`;

  return (
    <div className="done-choice">
      <button aria-label={nameOf("I did not do it")} className="ghost-button" onClick={() => onChoose(0)} type="button">
        I did not do it
      </button>
      {parts.length > 0 && (
        <label>
          I did only
          <select aria-label={nameOf("I did only")} onChange={(event) => setDone(Number(event.target.value))} value={done}>
            <option value={0}>a part of it</option>
            {parts.map((part) => <option key={part} value={part}>{formatDuration(part)} of it</option>)}
          </select>
        </label>
      )}
      {done > 0 && (
        <button
          aria-label={nameOf(`Plan the other ${formatDuration(minutes - done)} again`)}
          className="ghost-button"
          onClick={() => onChoose(done)}
          type="button"
        >
          Plan the other {formatDuration(minutes - done)} again
        </button>
      )}
    </div>
  );
}
