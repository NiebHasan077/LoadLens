"use client";

import { useEffect, useState } from "react";
import { fromLocalInput, toLocalInput } from "@/lib/loadlens/date-inputs";
import { isRoutineEvent } from "@/lib/loadlens/routines";
import type {
  FixedEvent,
  FlexibleTask,
  Priority,
} from "@/lib/loadlens/types";

export type CalendarEditTarget =
  | { kind: "event"; event: FixedEvent }
  | { kind: "task"; task: FlexibleTask };

export function CalendarItemEditor({
  target,
  onClose,
  onDeleteTask,
  onDiscuss,
  onSaveEvent,
  onSaveTask,
  timeZone,
}: {
  target: CalendarEditTarget;
  onClose: () => void;
  onDeleteTask: (id: string) => void;
  onDiscuss: (target: CalendarEditTarget) => void;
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

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (!title.trim() || !startAt || !endAt) {
      setError("Title and time fields are required.");
      return;
    }
    const nextStart = fromLocalInput(startAt, timeZone);
    const nextEnd = fromLocalInput(endAt, timeZone);
    if (Date.parse(nextStart) >= Date.parse(nextEnd)) {
      setError(target.kind === "event" ? "The event must end after it starts." : "The deadline must be after the earliest start.");
      return;
    }

    if (target.kind === "event") {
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

    const estimatedMinutes = Number(duration);
    const minimumBlockMinutes = Number(minimumBlock);
    if (
      !Number.isInteger(estimatedMinutes) ||
      estimatedMinutes <= 0 ||
      estimatedMinutes % 15 !== 0
    ) {
      setError("Task duration must be a positive multiple of fifteen minutes.");
      return;
    }
    if (
      splittingAllowed &&
      (!Number.isInteger(minimumBlockMinutes) ||
        minimumBlockMinutes < 15 ||
        minimumBlockMinutes > estimatedMinutes ||
        minimumBlockMinutes % 15 !== 0)
    ) {
      setError("The minimum block must be a fifteen-minute multiple no longer than the task.");
      return;
    }
    onSaveTask({
      ...target.task,
      title: title.trim(),
      earliestStartAt: nextStart,
      deadlineAt: nextEnd,
      estimatedMinutes,
      priority,
      preferredLocation: location,
      splitting: splittingAllowed
        ? { allowed: true, minimumBlockMinutes }
        : { allowed: false },
    });
  }

  const routine = target.kind === "event" && isRoutineEvent(target.event);
  const canDeleteTask = target.kind === "task" && target.task.source.kind === "manual";
  return (
    <div className="editor-backdrop" onMouseDown={onClose}>
      <section
        aria-labelledby="calendar-editor-title"
        aria-modal="true"
        className="calendar-editor"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="calendar-editor-heading">
          <div>
            <span className="section-kicker">
              {target.kind === "event"
                ? routine
                  ? "Routine exception"
                  : "Fixed event"
                : "Flexible task"}
            </span>
            <h2 id="calendar-editor-title">
              {target.kind === "event" ? "Edit calendar event" : "Edit task and replan"}
            </h2>
          </div>
          <button aria-label="Close editor" className="editor-close" onClick={onClose} type="button">×</button>
        </div>
        <p className="editor-description">
          {target.kind === "event"
            ? routine
              ? "This changes only this routine occurrence; the remaining routine stays automatic."
              : "Campus commutes and lunch will be recalculated around the updated commitment."
            : "Update the task’s scheduling window, duration, or priority. LoadLens will replace its generated blocks with a new proposal."}
        </p>
        <form className="calendar-editor-form" onSubmit={submit}>
          <label className="editor-wide">
            Title
            <input maxLength={120} onChange={(event) => setTitle(event.target.value)} value={title} />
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
            <>
              <label>
                Event type
                <select onChange={(event) => setCategory(event.target.value as FixedEvent["category"])} value={category}>
                  <option value="class">Class</option>
                  <option value="work">Work</option>
                  <option value="exam">Exam</option>
                  <option value="meeting">Meeting</option>
                  <option value="personal">Personal</option>
                  <option value="travel">Travel</option>
                </select>
              </label>
              <label>
                Location
                <select onChange={(event) => setLocation(event.target.value as NonNullable<FixedEvent["location"]>)} value={location}>
                  <option value="campus">Campus</option>
                  <option value="home">Home</option>
                  <option value="off-campus">Off campus</option>
                  <option value="online">Online</option>
                </select>
              </label>
            </>
          ) : (
            <>
              <label>
                Total effort (minutes)
                <input min="15" onChange={(event) => setDuration(event.target.value)} step="15" type="number" value={duration} />
              </label>
              <label>
                Priority
                <select onChange={(event) => setPriority(event.target.value as Priority)} value={priority}>
                  <option value="must">Must do</option>
                  <option value="should">Should do</option>
                  <option value="could">Could do</option>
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
                  <option value="campus">Campus</option>
                  <option value="home">Home</option>
                  <option value="off-campus">Off campus</option>
                  <option value="online">Online</option>
                </select>
              </label>
            </>
          )}
          {error && <p className="form-error editor-wide" role="alert">{error}</p>}
          <div className="calendar-editor-actions editor-wide">
            {canDeleteTask && (
              <button
                aria-label={`Delete ${target.task.title}`}
                className="ghost-button danger-button"
                onClick={() => onDeleteTask(target.task.id)}
                type="button"
              >
                Delete task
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
      </section>
    </div>
  );
}
