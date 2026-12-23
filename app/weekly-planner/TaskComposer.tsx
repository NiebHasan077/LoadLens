"use client";

import { useEffect, useState } from "react";
import {
  type ClaudeTaskDraft,
  type ParsedTaskDraft,
  type TaskDraftContext,
} from "@/lib/loadlens/claude-contracts";
import type {
  FlexibleTask,
  Priority,
} from "@/lib/loadlens/types";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import { newManualTaskId } from "@/lib/loadlens/task-ids";
import { fromLocalInput, toLocalInput } from "@/lib/loadlens/date-inputs";
import { weekOf } from "@/lib/loadlens/planner-week";

export type EditableTask = {
  title: string;
  earliestStartAt: string;
  deadlineAt: string;
  estimatedMinutes: string;
  priority: "" | Priority;
  splittingAllowed: "" | "true" | "false";
  minimumBlockMinutes: string;
  preferredLocation: "" | NonNullable<FlexibleTask["preferredLocation"]>;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The form's starting values: from the start of the week's plan, due by
 * Friday evening, or by the end of the week when Friday evening is less than
 * a day away or past.
 */
export function defaultEditableTask(context: TaskDraftContext): EditableTask {
  const { dates, timeZone } = weekOf(context);
  const friday = `${dates[4]}T18:00`;
  const fridayIsAhead =
    Date.parse(fromLocalInput(friday, timeZone)) - Date.parse(context.horizonStartAt) >= DAY_MS;
  return {
    title: "",
    earliestStartAt: toLocalInput(context.horizonStartAt, timeZone),
    deadlineAt: fridayIsAhead ? friday : toLocalInput(context.horizonEndAt, timeZone),
    estimatedMinutes: "120",
    priority: "should",
    splittingAllowed: "true",
    minimumBlockMinutes: "60",
    preferredLocation: "home",
  };
}

function editableFromClaude(draft: ClaudeTaskDraft, timeZone: string): EditableTask {
  return {
    title: draft.title ?? "",
    earliestStartAt: toLocalInput(draft.earliestStartAt, timeZone),
    deadlineAt: toLocalInput(draft.deadlineAt, timeZone),
    estimatedMinutes: draft.estimatedMinutes?.toString() ?? "",
    priority: draft.priority ?? "",
    splittingAllowed:
      draft.splittingAllowed === null ? "" : String(draft.splittingAllowed) as "true" | "false",
    minimumBlockMinutes: draft.minimumBlockMinutes?.toString() ?? "",
    preferredLocation: draft.preferredLocation ?? "",
  };
}

function TaskComposer({
  context,
  initialEditable,
  isWeekOver,
  takenTaskIds,
  onAdd,
}: {
  context: TaskDraftContext;
  initialEditable?: EditableTask;
  isWeekOver: boolean;
  takenTaskIds: readonly string[];
  onAdd: (task: FlexibleTask) => void;
}) {
  const [studentText, setStudentText] = useState("");
  const [editable, setEditable] = useState<EditableTask>(
    () => initialEditable ?? defaultEditableTask(context),
  );
  const [parseState, setParseState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [parseMessage, setParseMessage] = useState("");
  const [missingFields, setMissingFields] = useState<string[]>([]);
  const [formError, setFormError] = useState("");

  function update<K extends keyof EditableTask>(key: K, value: EditableTask[K]) {
    setEditable((current) => ({ ...current, [key]: value }));
  }

  async function parseWithClaude() {
    if (!studentText.trim()) return;
    setParseState("loading");
    setParseMessage("");
    try {
      const response = await fetchWithTimeout("/api/claude/task-draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: studentText, context }),
      }, browserWaitMs("taskDraft"));
      const result = (await response.json()) as ParsedTaskDraft & { message?: string };
      if (!response.ok) throw new Error(result.message ?? "The AI service could not parse this task.");
      setEditable(editableFromClaude(result.draft, context.timezone));
      setMissingFields(result.missingFields);
      setParseState("ready");
      setParseMessage(
        result.missingFields.length
          ? "The AI parser left unsupported fields blank. Complete them before adding the task."
          : "Draft extracted. Review every field before adding it to the plan.",
      );
    } catch (error) {
      setParseState("error");
      setParseMessage(
        error instanceof Error && error.name === "AbortError"
          ? "The AI service took too long to answer. Use the manual fields below."
          : error instanceof Error
            ? error.message
            : "The AI service is unavailable. Use the manual fields below.",
      );
    }
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError("");
    const duration = Number(editable.estimatedMinutes);
    const minimumBlock = Number(editable.minimumBlockMinutes);
    if (!Number.isInteger(duration) || duration <= 0 || duration % 15 !== 0) {
      setFormError("Duration must be a positive multiple of 15 minutes.");
      return;
    }
    if (
      editable.splittingAllowed === "true" &&
      (!Number.isInteger(minimumBlock) ||
        minimumBlock < 15 ||
        minimumBlock > duration ||
        minimumBlock % 15 !== 0)
    ) {
      setFormError("Minimum block must be a 15-minute multiple no longer than the task.");
      return;
    }

    const title = editable.title.trim();
    if (!title) {
      setFormError("Give the task a name.");
      return;
    }
    const earliestStartAt = editable.earliestStartAt
      ? fromLocalInput(editable.earliestStartAt, context.timezone)
      : context.horizonStartAt;
    const deadlineAt = fromLocalInput(editable.deadlineAt, context.timezone);
    if (Date.parse(earliestStartAt) >= Date.parse(deadlineAt)) {
      setFormError("The deadline must be after the earliest start.");
      return;
    }

    onAdd({
      id: newManualTaskId(takenTaskIds),
      title,
      earliestStartAt,
      deadlineAt,
      estimatedMinutes: duration,
      priority: editable.priority as Priority,
      splitting:
        editable.splittingAllowed === "true"
          ? { allowed: true, minimumBlockMinutes: minimumBlock }
          : { allowed: false },
      preferredLocation: editable.preferredLocation || undefined,
      source: { kind: "manual", label: "Student confirmed" },
      estimateConfirmed: true,
    });
  }

  return (
    <section className="task-composer">
      {/* The AI reads dates only within the week, which has none left once it is over. */}
      {!isWeekOver && (
        <div className="claude-entry">
          <div>
            <span className="section-kicker">Optional AI task parser</span>
            <h2>Describe the task naturally</h2>
            <p>The AI extracts only what you say. It cannot estimate effort or choose importance.</p>
          </div>
          <label>
            Task description
            <textarea
              maxLength={1000}
              onChange={(event) => setStudentText(event.target.value)}
              placeholder="Study for Thursday's exam for 3 hours. This is a must-do task and I can split it into 60-minute blocks."
              value={studentText}
            />
          </label>
          <button
            className="claude-button"
            disabled={parseState === "loading" || !studentText.trim()}
            onClick={parseWithClaude}
            type="button"
          >
            {parseState === "loading" ? "Parsing…" : "Parse into editable fields"}
          </button>
          {parseMessage && (
            <p className={`inline-message ${parseState}`} role="status">
              {parseMessage}
            </p>
          )}
        </div>
      )}

      <form className="task-fields" onSubmit={submit}>
        <div className="task-fields-heading">
          <div>
            <span className="section-kicker">Student confirmation required</span>
            <h2>Review the task draft</h2>
          </div>
          {initialEditable
            ? <span className="prefilled-badge">Clicked time prefilled</span>
            : missingFields.length > 0 && <span className="warning-badge">Missing fields</span>}
        </div>
        <label>
          Task name
          <input
            onChange={(event) => update("title", event.target.value)}
            placeholder="Prepare lab notes"
            required
            value={editable.title}
          />
        </label>
        <label>
          Earliest start
          <input
            onChange={(event) => update("earliestStartAt", event.target.value)}
            type="datetime-local"
            value={editable.earliestStartAt}
          />
        </label>
        <label>
          Deadline
          <input
            onChange={(event) => update("deadlineAt", event.target.value)}
            required
            type="datetime-local"
            value={editable.deadlineAt}
          />
        </label>
        <label>
          Duration (minutes)
          <input
            min="15"
            onChange={(event) => update("estimatedMinutes", event.target.value)}
            required
            step="15"
            type="number"
            value={editable.estimatedMinutes}
          />
        </label>
        <label>
          Priority
          <select
            onChange={(event) => update("priority", event.target.value as EditableTask["priority"])}
            required
            value={editable.priority}
          >
            <option value="">Choose</option>
            <option value="must">Must do</option>
            <option value="should">Should do</option>
            <option value="could">Could do</option>
          </select>
        </label>
        <label>
          Can be split?
          <select
            onChange={(event) => update("splittingAllowed", event.target.value as EditableTask["splittingAllowed"])}
            required
            value={editable.splittingAllowed}
          >
            <option value="">Choose</option>
            <option value="true">Yes</option>
            <option value="false">No</option>
          </select>
        </label>
        {editable.splittingAllowed === "true" && (
          <label>
            Minimum block (minutes)
            <input
              min="15"
              onChange={(event) => update("minimumBlockMinutes", event.target.value)}
              required
              step="15"
              type="number"
              value={editable.minimumBlockMinutes}
            />
          </label>
        )}
        <label>
          Preferred location
          <select
            onChange={(event) => update("preferredLocation", event.target.value as EditableTask["preferredLocation"])}
            value={editable.preferredLocation}
          >
            <option value="">No preference</option>
            <option value="campus">Campus</option>
            <option value="home">Home</option>
            <option value="off-campus">Off campus</option>
            <option value="online">Online</option>
          </select>
        </label>
        <div className="task-submit">
          {formError && <p className="form-error" role="alert">{formError}</p>}
          <button className="primary-button" type="submit">Confirm task and replan</button>
        </div>
      </form>
    </section>
  );
}

function formDescription(isPrefilled: boolean, isWeekOver: boolean) {
  if (isWeekOver) {
    return "This week is over. Give the task a later deadline, and it comes along when you start the new week.";
  }
  return isPrefilled
    ? "The clicked time is the earliest start. Confirm the effort and deadline; LoadLens will then rebuild the week around the new task."
    : "Describe a task or complete the fields manually. LoadLens will replan only after you confirm it.";
}

export function TaskComposerDialog({
  context,
  initialEditable,
  isWeekOver,
  onAdd,
  onClose,
  takenTaskIds,
}: {
  context: TaskDraftContext;
  initialEditable?: EditableTask;
  isWeekOver: boolean;
  onAdd: (task: FlexibleTask) => void;
  onClose: () => void;
  takenTaskIds: readonly string[];
}) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="editor-backdrop" onMouseDown={onClose}>
      <section
        aria-labelledby="new-task-dialog-title"
        aria-modal="true"
        className="calendar-editor weekly-task-editor"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
      >
        <div className="calendar-editor-heading">
          <div>
            <span className="section-kicker">Flexible weekly work</span>
            <h2 id="new-task-dialog-title">Add task and replan</h2>
          </div>
          <button aria-label="Close task form" className="editor-close" onClick={onClose} type="button">×</button>
        </div>
        <p className="editor-description">
          {formDescription(initialEditable !== undefined, isWeekOver)}
        </p>
        <TaskComposer
          context={context}
          initialEditable={initialEditable}
          isWeekOver={isWeekOver}
          onAdd={onAdd}
          takenTaskIds={takenTaskIds}
        />
      </section>
    </div>
  );
}
