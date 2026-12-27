import { useState } from "react";
import { dayAndTimes } from "@/lib/loadlens/calendar-display";
import { fromLocalInput, toLocalInput } from "@/lib/loadlens/date-inputs";
import { LOCATION_LABELS, PRIORITY_LABELS } from "@/lib/loadlens/labels";
import { repeatsWeekly } from "@/lib/loadlens/new-week";
import { LONGEST_TITLE } from "@/lib/loadlens/planner-items";
import { isRoutineEvent } from "@/lib/loadlens/routines";
import { minutesOf } from "@/lib/loadlens/scheduling-helpers";
import { isSample } from "@/lib/loadlens/source";
import { problemWithTask } from "@/lib/loadlens/task-form";
import type {
  FixedEvent,
  FlexibleTask,
  Priority,
  ScheduledTaskBlock,
} from "@/lib/loadlens/types";
import { Dialog } from "../Dialog";
import { Options } from "../Options";
import { DoneChoice } from "./DoneChoice";
import { EventTypeAndPlace } from "./EventTypeAndPlace";

export type CalendarEditTarget =
  | { kind: "event"; event: FixedEvent }
  /** `startedBlock` is the block that the student opened the task from, when its time has started. */
  | { kind: "task"; task: FlexibleTask; startedBlock?: ScheduledTaskBlock };

export function CalendarItemEditor({
  isNextWeek,
  nextSlot,
  target,
  onCancelEvent,
  onClose,
  onDelete,
  onDiscuss,
  onEndBlock,
  onSaveEvent,
  onSaveTask,
  timeZone,
}: {
  isNextWeek: boolean;
  /** The next quarter hour: no work after it can be done yet. */
  nextSlot: number;
  target: CalendarEditTarget;
  /** A class or work shift does not take place this time. */
  onCancelEvent: (event: FixedEvent) => void;
  onClose: () => void;
  onDelete: (target: CalendarEditTarget) => void;
  onDiscuss: (target: CalendarEditTarget) => void;
  /** The student did the work of a started block only until `endAt`, which is its start when they did none. */
  onEndBlock: (startedBlock: ScheduledTaskBlock, endAt: string) => void;
  onSaveEvent: (event: FixedEvent) => void;
  onSaveTask: (task: FlexibleTask) => void;
  timeZone: string;
}) {
  const item = target.kind === "event" ? target.event : target.task;
  const [title, setTitle] = useState(item.title);
  const [startAt, setStartAt] = useState(
    toLocalInput(target.kind === "event" ? target.event.startAt : target.task.earliestStartAt, timeZone),
  );
  const [endAt, setEndAt] = useState(
    toLocalInput(target.kind === "event" ? target.event.endAt : target.task.deadlineAt, timeZone),
  );
  const [category, setCategory] = useState<FixedEvent["category"]>(
    target.kind === "event" ? target.event.category : "personal",
  );
  const [location, setLocation] = useState<NonNullable<FixedEvent["location"]>>(
    target.kind === "event" ? target.event.location ?? "home" : target.task.preferredLocation ?? "home",
  );
  const [duration, setDuration] = useState(
    target.kind === "task" ? String(target.task.estimatedMinutes) : "",
  );
  const [priority, setPriority] = useState<Priority>(
    target.kind === "task" ? target.task.priority : "should",
  );
  const [splittingAllowed, setSplittingAllowed] = useState(
    target.kind === "task" ? target.task.splitting.allowed : false,
  );
  const [minimumBlock, setMinimumBlock] = useState(
    target.kind === "task" && target.task.splitting.allowed
      ? String(target.task.splitting.minimumBlockMinutes)
      : "60",
  );
  const [error, setError] = useState("");

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!title.trim() || !startAt || !endAt) {
      setError("Title and time fields are required.");
      return;
    }
    const nextStart = fromLocalInput(startAt, timeZone);
    const nextEnd = fromLocalInput(endAt, timeZone);

    if (target.kind === "event") {
      if (Date.parse(nextStart) >= Date.parse(nextEnd)) {
        setError("The event must end after it starts.");
        return;
      }
      onSaveEvent({
        ...target.event,
        title: title.trim(),
        startAt: nextStart,
        endAt: nextEnd,
        category,
        location,
      });
      return;
    }

    const task: FlexibleTask = {
      ...target.task,
      title: title.trim(),
      earliestStartAt: nextStart,
      deadlineAt: nextEnd,
      estimatedMinutes: Number(duration),
      priority,
      preferredLocation: location,
      splitting: splittingAllowed
        ? { allowed: true, minimumBlockMinutes: Number(minimumBlock) }
        : { allowed: false },
    };
    const problem = problemWithTask(task);
    if (problem) setError(problem);
    else onSaveTask(task);
  }

  const routine = target.kind === "event" && isRoutineEvent(target.event);
  const canDelete = !isSample(item.source) && !routine;
  const startedBlock = target.kind === "task" ? target.startedBlock : undefined;
  const weekly = target.kind === "event" && canDelete && repeatsWeekly(target.event) ? target.event : undefined;
  return (
    <Dialog
      closeLabel="Close editor"
      description={target.kind === "event"
        ? routine
          ? "This changes only this routine occurrence; the remaining routine stays automatic."
          : "Campus commutes and lunch will be recalculated around the updated commitment."
        : "Update the task’s scheduling window, duration, or priority. LoadLens will replace its generated blocks with a new proposal."}
      kicker={target.kind === "event"
        ? routine
          ? "Routine exception"
          : "Fixed event"
        : "Flexible task"}
      onClose={onClose}
      title={target.kind === "event" ? "Edit calendar event" : "Edit task and replan"}
    >
      {startedBlock && (
        <div className="editor-choice">
          <p>
            {dayAndTimes(startedBlock, timeZone)}: LoadLens counts this block as done, because its time has started.
          </p>
          <DoneChoice
            minutes={minutesOf([startedBlock])}
            onChoose={(done) =>
              onEndBlock(startedBlock, new Date(Date.parse(startedBlock.startAt) + done * 60_000).toISOString())}
            possible={(nextSlot - Date.parse(startedBlock.startAt)) / 60_000}
          />
        </div>
      )}
      {weekly && (
        <div className="editor-choice">
          <p>LoadLens plans this {weekly.category === "work" ? "shift" : "class"} every week, until you delete it.</p>
          <button className="ghost-button" onClick={() => onCancelEvent(weekly)} type="button">
            Canceled {isNextWeek ? "next" : "this"} week
          </button>
        </div>
      )}
      <form className="calendar-editor-form" onSubmit={submit}>
        <label className="editor-wide">
          Title
          <input maxLength={LONGEST_TITLE} onChange={(event) => setTitle(event.target.value)} value={title} />
        </label>
        <label>
          {target.kind === "event" ? "Starts" : "Do not schedule before"}
          <input onChange={(event) => setStartAt(event.target.value)} type="datetime-local" value={startAt} />
        </label>
        <label>
          {target.kind === "event" ? "Ends" : "Complete by"}
          <input onChange={(event) => setEndAt(event.target.value)} type="datetime-local" value={endAt} />
        </label>
        {target.kind === "event" ? (
          <EventTypeAndPlace
            category={category}
            location={location}
            onCategoryChange={setCategory}
            onLocationChange={setLocation}
          />
        ) : (
          <>
            <label>
              Total effort (minutes)
              <input min="15" onChange={(event) => setDuration(event.target.value)} step="15" type="number" value={duration} />
            </label>
            <label>
              Priority
              <select onChange={(event) => setPriority(event.target.value as Priority)} value={priority}>
                <Options labels={PRIORITY_LABELS} />
              </select>
            </label>
            <label>
              Can be split?
              <select onChange={(event) => setSplittingAllowed(event.target.value === "true")} value={String(splittingAllowed)}>
                <option value="true">Yes</option>
                <option value="false">No</option>
              </select>
            </label>
            {splittingAllowed && (
              <label>
                Minimum block (minutes)
                <input min="15" onChange={(event) => setMinimumBlock(event.target.value)} step="15" type="number" value={minimumBlock} />
              </label>
            )}
            <label>
              Preferred location
              <select onChange={(event) => setLocation(event.target.value as NonNullable<FixedEvent["location"]>)} value={location}>
                <Options labels={LOCATION_LABELS} />
              </select>
            </label>
          </>
        )}
        {error && <p className="form-error editor-wide" role="alert">{error}</p>}
        <div className="calendar-editor-actions editor-wide">
          {canDelete && (
            <button
              aria-label={`Delete ${item.title}`}
              className="ghost-button danger-button"
              onClick={() => onDelete(target)}
              type="button"
            >
              {target.kind === "event" ? "Delete event" : "Delete task"}
            </button>
          )}
          <button className="coach-editor-button" onClick={() => onDiscuss(target)} type="button">
            <span aria-hidden="true">✦</span> Ask LoadLens about this
          </button>
          <button className="ghost-button" onClick={onClose} type="button">Cancel</button>
          <button className="primary-button" type="submit">
            {target.kind === "event" ? "Save event and replan" : "Save task and replan"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
