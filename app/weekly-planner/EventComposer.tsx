import { useState, type FormEvent } from "react";
import { formatDuration } from "@/lib/loadlens/calendar-display";
import {
  emptyEventDraft,
  endsNextDay,
  eventMinutes,
  eventsFromDraft,
  placeOf,
  type EventDraft,
} from "@/lib/loadlens/event-form";
import { LONGEST_TITLE } from "@/lib/loadlens/planner-items";
import type { PlannerWeek } from "@/lib/loadlens/planner-week";
import type { FixedEvent } from "@/lib/loadlens/types";
import { Dialog } from "../Dialog";
import { DAY_LABELS } from "./calendar";
import { EventTypeAndPlace } from "./EventTypeAndPlace";

/** The form that adds an event at set times, once or on several days of the week. */
export function EventComposerDialog({
  isWeekOver,
  onAdd,
  onClose,
  takenEventIds,
  week,
}: {
  isWeekOver: boolean;
  onAdd: (events: FixedEvent[]) => void;
  onClose: () => void;
  takenEventIds: readonly string[];
  week: PlannerWeek;
}) {
  const [draft, setDraft] = useState(emptyEventDraft);
  const [problem, setProblem] = useState("");
  const minutes = eventMinutes(draft);

  function update(change: Partial<EventDraft>) {
    setDraft((current) => ({ ...current, ...change }));
  }

  function toggleDay(date: string) {
    update({
      dates: draft.dates.includes(date)
        ? draft.dates.filter((chosen) => chosen !== date)
        : [...draft.dates, date],
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = eventsFromDraft(draft, week, takenEventIds);
    if ("problem" in result) setProblem(result.problem);
    else onAdd(result.events);
  }

  return (
    <Dialog
      closeLabel="Close event form"
      description={isWeekOver
        ? "This week is over. A class or work shift you add comes along when you start the new week."
        : "For classes, shifts and anything else at a set time. LoadLens plans your tasks around it."}
      kicker="Fixed event"
      onClose={onClose}
      startsInFirstField
      title="Add events and replan"
    >
      {/* The form names what is missing itself, one thing at a time. */}
      <form className="calendar-editor-form" noValidate onSubmit={submit}>
        <label className="editor-wide">
          Title
          <input
            maxLength={LONGEST_TITLE}
            onChange={(event) => update({ title: event.target.value })}
            placeholder="Chemistry 101"
            required
            value={draft.title}
          />
        </label>
        <fieldset className="editor-wide">
          <legend>Days</legend>
          <div className="weekday-picker whole-week">
            {week.dates.map((date, day) => (
              <label className={draft.dates.includes(date) ? "selected" : ""} key={date}>
                <input checked={draft.dates.includes(date)} onChange={() => toggleDay(date)} type="checkbox" />
                {DAY_LABELS[day]} <b>{Number(date.slice(-2))}</b>
              </label>
            ))}
          </div>
        </fieldset>
        <label>
          Starts
          <input onChange={(event) => update({ startTime: event.target.value })} required type="time" value={draft.startTime} />
        </label>
        <label>
          Ends
          <input onChange={(event) => update({ endTime: event.target.value })} required type="time" value={draft.endTime} />
        </label>
        <p aria-live="polite" className="event-length editor-wide">
          {minutes && `Lasts ${formatDuration(minutes)}${endsNextDay(draft) ? ", until the next day" : ""}`}
        </p>
        <EventTypeAndPlace
          category={draft.category}
          location={placeOf(draft)}
          onCategoryChange={(category) => update({ category })}
          onLocationChange={(location) => update({ location })}
        />
        {problem && <p className="form-error editor-wide" role="alert">{problem}</p>}
        <div className="calendar-editor-actions editor-wide">
          <button className="ghost-button" onClick={onClose} type="button">Cancel</button>
          <button className="primary-button" type="submit">Add and replan</button>
        </div>
      </form>
    </Dialog>
  );
}
