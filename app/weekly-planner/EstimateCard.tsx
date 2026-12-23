"use client";

import { useState } from "react";
import { formatTime, formatWeekday } from "@/lib/loadlens/calendar-display";
import type {
  FlexibleTask,
  ImportedTaskDraft,
  PlanningSettings,
  Priority,
} from "@/lib/loadlens/types";

export function EstimateCard({
  draft,
  onConfirm,
  settings,
}: {
  draft: ImportedTaskDraft;
  onConfirm: (task: FlexibleTask) => void;
  settings: PlanningSettings;
}) {
  const [durationHours, setDurationHours] = useState("5");
  const [priority, setPriority] = useState<Priority>("must");
  const [durationError, setDurationError] = useState("");

  function confirm() {
    const hours = Number(durationHours);
    const duration = Math.round(hours * 60);
    if (
      !Number.isFinite(hours) ||
      hours < 0.25 ||
      hours > 24 ||
      duration % 15 !== 0
    ) {
      setDurationError("Enter 0.25 to 24 hours in 15-minute increments.");
      return;
    }
    onConfirm({
      id: draft.id,
      title: draft.title,
      earliestStartAt: settings.horizonStartAt,
      deadlineAt: draft.deadlineAt!,
      estimatedMinutes: duration,
      priority,
      splitting:
        duration >= 120
          ? { allowed: true, minimumBlockMinutes: 60 }
          : { allowed: false },
      preferredLocation: "home",
      source: draft.source,
      estimateConfirmed: true,
    });
  }

  return (
    <article className="estimate-card">
      <div className="source-row">
        <span className="source-pill canvas">Canvas</span>
        {draft.deadlineAt && (
          <span>
            Due {formatWeekday(draft.deadlineAt, settings.timezone)} · {formatTime(draft.deadlineAt, settings.timezone)}
          </span>
        )}
      </div>
      <h3>{draft.title}</h3>
      <p>Canvas supplied the deadline. Confirm how much time you expect to need.</p>
      <div className="compact-fields">
        <label>
          Estimated hours
          <input
            aria-describedby={`${draft.id}-duration-help`}
            inputMode="decimal"
            max="24"
            min="0.25"
            onChange={(event) => {
              setDurationHours(event.target.value);
              setDurationError("");
            }}
            required
            step="0.25"
            type="number"
            value={durationHours}
          />
          <small className="estimate-field-help" id={`${draft.id}-duration-help`}>
            15-minute increments, such as 2.5
          </small>
        </label>
        <label>
          Priority
          <select value={priority} onChange={(event) => setPriority(event.target.value as Priority)}>
            <option value="must">Must do</option>
            <option value="should">Should do</option>
            <option value="could">Could do</option>
          </select>
        </label>
      </div>
      {durationError && <p className="form-error" role="alert">{durationError}</p>}
      <button className="primary-button full" onClick={confirm} type="button">
        Confirm estimate and replan
      </button>
    </article>
  );
}
