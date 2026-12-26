"use client";

import {
  useEffect,
  useState,
  type FormEvent,
} from "react";
import {
  WEEKDAY_NAMES,
  type WeeklyEffort,
  type WeekdayIndex,
} from "@/lib/loadlens/course-planner";
import { LATEST_EDITABLE_MINUTE } from "@/lib/loadlens/calendar-display";
import { DISPLAY_START, DAY_SHORT, formatMinute, meetingSummary } from "./calendar";
import {
  emptyTaskDraft,
  type WeeklyTaskDraft,
  type CourseCalendarTarget,
  draftFromCommitment,
  timeToMinute,
} from "./task-draft";

/** A course meeting's details, or the editor that adds or changes a weekly task. */
export function CourseCalendarDialog({
  target,
  onClose,
  onDiscuss,
  onSave,
  onDelete,
}: {
  target: CourseCalendarTarget;
  onClose: () => void;
  onDiscuss: (target: Exclude<CourseCalendarTarget, { kind: "create" }>) => void;
  onSave: (draft: WeeklyTaskDraft) => void;
  onDelete: (id: string) => void;
}) {
  const initialDraft = target.kind === "commitment"
    ? draftFromCommitment(target.commitment)
    : target.kind === "create"
      ? target.draft
      : emptyTaskDraft;
  const [draft, setDraft] = useState<WeeklyTaskDraft>({
    ...initialDraft,
    days: [...initialDraft.days],
  });
  const [error, setError] = useState("");

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  function toggleDay(day: WeekdayIndex) {
    setDraft((current) => ({
      ...current,
      days: current.days.includes(day)
        ? current.days.filter((candidate) => candidate !== day)
        : [...current.days, day].sort(),
    }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    const startMinute = timeToMinute(draft.startTime);
    const endMinute = timeToMinute(draft.endTime);
    if (!draft.title.trim()) {
      setError("Give this task a name.");
      return;
    }
    if (!draft.days.length) {
      setError("Choose at least one weekday.");
      return;
    }
    if (endMinute <= startMinute) {
      setError("End time must be after start time.");
      return;
    }
    if (startMinute < DISPLAY_START || endMinute > LATEST_EDITABLE_MINUTE) {
      setError("Choose a time between 6:00 AM and midnight.");
      return;
    }
    onSave({ ...draft, title: draft.title.trim() });
  }

  if (target.kind === "course") {
    return (
      <div className="editor-backdrop" onMouseDown={onClose}>
        <section
          aria-labelledby="course-detail-title"
          aria-modal="true"
          className="calendar-editor course-detail-dialog"
          onMouseDown={(event) => event.stopPropagation()}
          role="dialog"
        >
          <div className="calendar-editor-heading">
            <div>
              <span className="section-kicker">Selected course · Section {target.course.section}</span>
              <h2 id="course-detail-title">{target.course.code} · {target.course.title}</h2>
            </div>
            <button aria-label="Close course details" className="editor-close" onClick={onClose} type="button">×</button>
          </div>
          <p className="editor-description">
            Course meetings come from registration data, so their time is read-only here. Deselect the section to remove it from the draft.
          </p>
          <dl className="course-detail-grid">
            <div><dt>Credits</dt><dd>{target.course.credits}</dd></div>
            <div><dt>Selected meeting</dt><dd>{WEEKDAY_NAMES[target.meeting.day]} · {formatMinute(target.meeting.startMinute)}–{formatMinute(target.meeting.endMinute)}</dd></div>
            <div className="wide"><dt>Weekly schedule</dt><dd>{meetingSummary(target.course)}</dd></div>
          </dl>
          <div className="calendar-editor-actions">
            <button className="coach-editor-button" onClick={() => onDiscuss(target)} type="button">
              <span aria-hidden="true">✦</span> Ask LoadLens about this
            </button>
            <button className="primary-button" onClick={onClose} type="button">Done</button>
          </div>
        </section>
      </div>
    );
  }

  const editing = target.kind === "commitment";
  return (
    <div className="editor-backdrop" onMouseDown={onClose}>
      <section
        aria-labelledby="course-task-editor-title"
        aria-modal="true"
        className="calendar-editor"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="calendar-editor-heading">
          <div>
            <span className="section-kicker">{editing ? "Weekly commitment" : "New calendar task"}</span>
            <h2 id="course-task-editor-title">{editing ? "View or edit task" : "Add task to your draft week"}</h2>
          </div>
          <button aria-label="Close task editor" className="editor-close" onClick={onClose} type="button">×</button>
        </div>
        <p className="editor-description">
          {editing
            ? "Changes apply to every selected weekday for this recurring task."
            : "The weekday and time came from the calendar space you selected. Adjust anything before saving."}
        </p>
        <form className="course-task-dialog-form" onSubmit={submit}>
          <label className="editor-wide">Task name<input autoFocus maxLength={80} onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))} placeholder="Study group" value={draft.title} /></label>
          <fieldset className="editor-wide">
            <legend>Repeats on</legend>
            <div className="weekday-picker">
              {DAY_SHORT.map((day, index) => (
                <label className={draft.days.includes(index as WeekdayIndex) ? "selected" : ""} key={day}>
                  <input checked={draft.days.includes(index as WeekdayIndex)} onChange={() => toggleDay(index as WeekdayIndex)} type="checkbox" />{day}
                </label>
              ))}
            </div>
          </fieldset>
          <label>Starts<input onChange={(event) => setDraft((current) => ({ ...current, startTime: event.target.value }))} required type="time" value={draft.startTime} /></label>
          <label>Ends<input onChange={(event) => setDraft((current) => ({ ...current, endTime: event.target.value }))} required type="time" value={draft.endTime} /></label>
          <label className="editor-wide">Workload<select onChange={(event) => setDraft((current) => ({ ...current, effort: event.target.value as WeeklyEffort }))} value={draft.effort}><option value="light">Light</option><option value="moderate">Moderate</option><option value="high">High</option></select></label>
          {error && <p className="form-error editor-wide" role="alert">{error}</p>}
          <div className="calendar-editor-actions editor-wide">
            {editing && (
              <button className="ghost-button danger-button" onClick={() => onDelete(target.commitment.id)} type="button">Delete task</button>
            )}
            {editing && (
              <button className="coach-editor-button" onClick={() => onDiscuss(target)} type="button">
                <span aria-hidden="true">✦</span> Ask LoadLens about this
              </button>
            )}
            <button className="ghost-button" onClick={onClose} type="button">Cancel</button>
            <button className="primary-button" type="submit">{editing ? "Save changes" : "Add task"}</button>
          </div>
        </form>
      </section>
    </div>
  );
}
