"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoursePlanner } from "./CoursePlanner";
import { ContextualCoachCard } from "./ContextualCoachCard";
import { LoadLensCoach } from "./LoadLensCoach";
import {
  type ClaudeTaskDraft,
  type ParsedTaskDraft,
  type TaskDraftContext,
} from "@/lib/loadlens/claude-contracts";
import type { ClaudeScheduleNarrative } from "@/lib/loadlens/claude-schedule";
import {
  createDemoScenario,
  DEMO_DATES,
  deriveDemoFixedEvents,
  isRoutineEvent,
  type RoutineExceptions,
} from "@/lib/loadlens/fixtures";
import { buildPlan } from "@/lib/loadlens/scheduler";
import {
  clearPlannerState,
  isWeeklyPlannerSnapshot,
  loadPlannerState,
  savePlannerState,
  type PersistenceStatus,
  type WeeklyPlannerSnapshot,
} from "@/lib/loadlens/persistence";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  Plan,
  Priority,
  SchedulingInput,
  WorkRhythm,
} from "@/lib/loadlens/types";
import {
  createCoachSessions,
  reconcileCoachSelectedTarget,
  resolveCoachConversationTarget,
  reduceCoachSession,
  type CoachSession,
  type CoachSessionAction,
  type CoachUndoOpportunity,
} from "@/lib/loadlens/coach-session";
import type {
  CoachError,
  CoachPlanner,
} from "@/lib/loadlens/coach-contracts";
import type {
  CoachChangeProposal,
  CoachSuccessfulResponse,
} from "@/lib/loadlens/coach-response";
import {
  buildWeeklyCoachContext,
  type WeeklyCoachState,
} from "@/lib/loadlens/coach-context";
import type { WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import {
  applyWeeklyCoachProposal as applyValidatedWeeklyCoachProposal,
  undoWeeklyCoachProposal,
} from "@/lib/loadlens/coach-weekly";
import {
  contextualPromptSessionActions,
  selectWeeklyContextualPrompt,
} from "@/lib/loadlens/contextual-prompts";
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  calendarHourMarks,
  formatCalendarHour,
  formatCalendarMinute,
} from "@/lib/loadlens/calendar-display";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";

type ClaudeProposalResponse = {
  plan: Plan;
  explanation: ClaudeScheduleNarrative;
  quality: { score: number; valid: true };
  promptIteration: number;
  alternativeRequest: number;
  generationAttempts: number;
};

type CalendarEditTarget =
  | { kind: "event"; event: FixedEvent }
  | { kind: "task"; task: FlexibleTask };

type PlanningMethod = "claude" | "deterministic";

const claudeProposalRequests = new Map<string, Promise<ClaudeProposalResponse>>();

function requestClaudeProposal(
  input: SchedulingInput,
  fingerprint: string,
  alternativeRequest = 0,
  previousPlanBlocks: Array<{
    taskId: string;
    startAt: string;
    endAt: string;
  }> = [],
) {
  const previousSignature = previousPlanBlocks
    .map((block) => `${block.taskId}:${block.startAt}:${block.endAt}`)
    .join("|");
  const cacheKey = `${fingerprint}:${alternativeRequest}:${previousSignature}`;
  const cached = claudeProposalRequests.get(cacheKey);
  if (cached) return cached;

  const request = fetchWithTimeout("/api/claude/plan-proposal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input, alternativeRequest, previousPlanBlocks }),
  // Routed full-week generation can take about a minute. Keep this below the
  // server's 120-second provider ceiling while allowing a normal response to
  // reach deterministic validation and the UI.
  }, 90_000)
    .then(async (response) => {
      const result = await response.json() as ClaudeProposalResponse & { message?: string };
      if (!response.ok) throw new Error(result.message ?? "Claude could not prepare a schedule.");
      return result;
    })
    .catch((error) => {
      claudeProposalRequests.delete(cacheKey);
      throw error;
    });

  claudeProposalRequests.set(cacheKey, request);
  return request;
}

const DISPLAY_START_MINUTES = CALENDAR_START_MINUTE;
const DISPLAY_END_MINUTES = CALENDAR_END_MINUTE;
const PIXELS_PER_MINUTE = 0.78;
const CALENDAR_HEADER_HEIGHT = 62;
const CALENDAR_VIEWPORT_HEIGHT =
  CALENDAR_HEADER_HEIGHT + CALENDAR_VISIBLE_MINUTES * PIXELS_PER_MINUTE;
const HEAT_SLOT_MINUTES = 30;
const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const eventEffortWeights: Record<FixedEvent["category"], number> = {
  exam: 1,
  work: 0.78,
  class: 0.72,
  meeting: 0.58,
  travel: 0.25,
  personal: 0.18,
};

const taskEffortWeights: Record<Priority, number> = {
  must: 0.92,
  should: 0.58,
  could: 0.36,
};

const sourceLabels = {
  "mock-university": "University",
  "mock-canvas": "Canvas",
  manual: "Personal",
};

function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  if (!hours) return `${remainder}m`;
  return remainder ? `${hours}h ${remainder}m` : `${hours}h`;
}

function formatTime(value: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}

function localDayKey(value: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function localMinutes(value: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

function localRangeEndMinutes(startAt: string, endAt: string) {
  const endMinute = localMinutes(endAt);
  return endMinute === 0 && localDayKey(startAt) !== localDayKey(endAt)
    ? DISPLAY_END_MINUTES
    : endMinute;
}

function planSummary(plan: Plan) {
  if (plan.feasibility === "infeasible") {
    return `${formatDuration(plan.metrics.unscheduledMustMinutes)} of must-do work cannot fit before its deadline.`;
  }
  if (plan.feasibility === "at-risk") {
    const reserve = plan.issues.find(
      (issue) => issue.code === "capacity-reserve-consumed",
    )?.minutes;
    if (reserve) {
      return `Required work fits, but it uses ${formatDuration(reserve)} of your protected reserve.`;
    }
    return "Required work fits, but at least one preference or should-do task needs attention.";
  }
  return "All must-do and should-do work fits while preserving your protected capacity.";
}

function statusLabel(plan: Plan) {
  if (plan.feasibility === "at-risk") return "At risk";
  if (plan.feasibility === "infeasible") return "Needs a change";
  return plan.feasibility[0].toUpperCase() + plan.feasibility.slice(1);
}

const workRhythmLabels: Record<WorkRhythm, string> = {
  "early-bird": "Early bird · mornings",
  flexible: "Flexible · no strong preference",
  "night-owl": "Night owl · evenings",
};

const persistenceLabels: Record<PersistenceStatus, string> = {
  loading: "Loading saved data…",
  saving: "Saving…",
  saved: "Changes saved",
  error: "Storage unavailable",
};

function loadBalanceSummary(plan: Plan) {
  return `Flexible-work peak ${formatDuration(plan.metrics.peakDailyFlexibleMinutes)}; daily spread ${formatDuration(plan.metrics.dailyFlexibleLoadSpreadMinutes)} across ${plan.metrics.activeFlexibleDays} active days.`;
}

function replacementSummary(current: Plan, accepted: Plan) {
  const scheduledDelta =
    current.metrics.scheduledMinutes - accepted.metrics.scheduledMinutes;
  const unscheduledMustDelta =
    current.metrics.unscheduledMustMinutes -
    accepted.metrics.unscheduledMustMinutes;

  const scheduledText = scheduledDelta
    ? `${formatDuration(Math.abs(scheduledDelta))} ${scheduledDelta > 0 ? "more" : "less"} flexible work is placed`
    : "The same amount of flexible work is placed";
  const riskText = unscheduledMustDelta
    ? `${formatDuration(Math.abs(unscheduledMustDelta))} ${unscheduledMustDelta > 0 ? "more" : "less"} must-do work is unscheduled`
    : "must-do shortfall is unchanged";
  return `${scheduledText}; ${riskText}.`;
}

function itemPosition(startAt: string, endAt: string) {
  const start = Math.max(localMinutes(startAt), DISPLAY_START_MINUTES);
  const end = Math.min(localRangeEndMinutes(startAt, endAt), DISPLAY_END_MINUTES);
  return {
    top: (start - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
    height: Math.max(24, (end - start) * PIXELS_PER_MINUTE),
  };
}

function isCompactBlock(startAt: string, endAt: string) {
  return (Date.parse(endAt) - Date.parse(startAt)) / 60000 <= 45;
}

function workloadForSlot(
  date: string,
  slotStart: number,
  slotMinutes: number,
  events: FixedEvent[],
  taskById: Map<string, FlexibleTask>,
  plan: Plan,
) {
  const slotEnd = slotStart + slotMinutes;
  const contributions = [
    ...events
      .filter((event) => localDayKey(event.startAt) === date)
      .map((event) => ({
        label: event.title,
        start: localMinutes(event.startAt),
        end: localRangeEndMinutes(event.startAt, event.endAt),
        weight: eventEffortWeights[event.category],
      })),
    ...plan.blocks
      .filter((block) => localDayKey(block.startAt) === date)
      .map((block) => {
        const task = taskById.get(block.taskId);
        return {
          label: task?.title ?? "Flexible task",
          start: localMinutes(block.startAt),
          end: localRangeEndMinutes(block.startAt, block.endAt),
          weight: task ? taskEffortWeights[task.priority] : 0.5,
        };
      }),
  ]
    .map((item) => ({
      ...item,
      overlap: Math.max(
        0,
        Math.min(item.end, slotEnd) - Math.max(item.start, slotStart),
      ),
    }))
    .filter((item) => item.overlap > 0);

  const load = contributions.reduce(
    (total, item) => total + (item.overlap / slotMinutes) * item.weight,
    0,
  );
  const occupiedMinutes = Math.min(
    slotMinutes,
    contributions.reduce((total, item) => total + item.overlap, 0),
  );

  return {
    intensity: Math.round(Math.min(1, load) * 255),
    occupiedMinutes,
    labels: contributions.map((item) => item.label),
  };
}

function heatColor(intensity: number) {
  const stops = [
    { at: 0, color: [249, 247, 241] },
    { at: 0.25, color: [248, 217, 174] },
    { at: 0.5, color: [244, 154, 99] },
    { at: 0.75, color: [211, 66, 70] },
    { at: 1, color: [91, 16, 43] },
  ];
  const amount = Math.max(0, Math.min(1, intensity / 255));
  const upperIndex = Math.min(
    stops.length - 1,
    Math.max(1, stops.findIndex((stop) => amount <= stop.at)),
  );
  const lower = stops[upperIndex - 1];
  const upper = stops[upperIndex];
  const progress = (amount - lower.at) / (upper.at - lower.at);
  const color = lower.color.map((channel, index) =>
    Math.round(channel + (upper.color[index] - channel) * progress),
  );
  return `rgb(${color.join(", ")})`;
}

function formatMinuteOfDay(minute: number) {
  return formatCalendarMinute(minute);
}

function WeekGrid({
  events,
  tasks,
  plan,
  canCreateAt,
  onCreateAt,
  onEditEvent,
  onEditTask,
}: {
  events: FixedEvent[];
  tasks: FlexibleTask[];
  plan: Plan;
  canCreateAt: (date: string, startMinute: number) => boolean;
  onCreateAt: (date: string, startMinute: number) => void;
  onEditEvent: (event: FixedEvent) => void;
  onEditTask: (task: FlexibleTask) => void;
}) {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const hours = calendarHourMarks();
  const clickableSlots = Array.from(
    { length: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) / 30 },
    (_, index) => DISPLAY_START_MINUTES + index * 30,
  );
  return (
    <div
      className="week-scroll calendar-scroll-window"
      aria-label="Proposed weekly plan"
      style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
    >
      <div className="week-grid">
        <div className="corner-label">CDT</div>
        {DEMO_DATES.map((date, index) => (
          <div className="day-heading" key={date}>
            <span>{DAY_LABELS[index]}</span>
            <strong>{Number(date.slice(-2))}</strong>
          </div>
        ))}

        <div className="time-rail" style={{ height: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}>
          {hours.map((hour) => (
            <span
              className="time-label"
              key={hour}
              style={{ top: (hour * 60 - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
            >
              {formatCalendarHour(hour)}
            </span>
          ))}
        </div>

        {DEMO_DATES.map((date) => {
          const dayEvents = events.filter((event) => localDayKey(event.startAt) === date);
          const dayBlocks = plan.blocks.filter((block) => localDayKey(block.startAt) === date);
          return (
            <div
              className="day-track"
              key={date}
              style={{ height: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span
                  aria-hidden="true"
                  className="hour-line"
                  key={hour}
                  style={{ top: (hour * 60 - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
                />
              ))}
              {clickableSlots
                .filter((slotStart) => canCreateAt(date, slotStart))
                .map((slotStart) => (
                  <button
                    aria-label={`Add a flexible task on ${DAY_NAMES[DEMO_DATES.indexOf(date)]} at ${formatMinuteOfDay(slotStart)}`}
                    className="weekly-slot-button"
                    key={slotStart}
                    onClick={() => onCreateAt(date, slotStart)}
                    style={{
                      height: 30 * PIXELS_PER_MINUTE,
                      top: (slotStart - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
                    }}
                    title={`Add flexible task · ${DAY_NAMES[DEMO_DATES.indexOf(date)]} at ${formatMinuteOfDay(slotStart)}`}
                    type="button"
                  />
                ))}
              {dayEvents.map((event) => {
                const position = itemPosition(event.startAt, event.endAt);
                const compact = isCompactBlock(event.startAt, event.endAt);
                return (
                  <button
                    className={`calendar-block fixed ${event.category} ${compact ? "compact" : ""}`}
                    key={event.id}
                    aria-label={`${event.title}, ${formatTime(event.startAt)} to ${formatTime(event.endAt)}, fixed ${sourceLabels[event.source.kind]} item`}
                    onClick={() => onEditEvent(event)}
                    style={position}
                    title={`${event.title}, ${formatTime(event.startAt)}–${formatTime(event.endAt)}. Click to edit.`}
                    type="button"
                  >
                    {compact ? (
                      <span className="compact-line">{event.title} · {formatTime(event.startAt)}</span>
                    ) : (
                      <><strong>{event.title}</strong><span>{formatTime(event.startAt)}</span></>
                    )}
                  </button>
                );
              })}
              {dayBlocks.map((block) => {
                const task = taskById.get(block.taskId);
                if (!task) return null;
                const position = itemPosition(block.startAt, block.endAt);
                const compact = isCompactBlock(block.startAt, block.endAt);
                return (
                  <button
                    className={`calendar-block task ${task.priority} ${compact ? "compact" : ""}`}
                    key={block.id}
                    aria-label={`${task.title}, ${formatTime(block.startAt)} to ${formatTime(block.endAt)}, ${task.priority} task`}
                    onClick={() => onEditTask(task)}
                    style={position}
                    title={`${task.title}, ${formatTime(block.startAt)}–${formatTime(block.endAt)}. Click to edit task constraints.`}
                    type="button"
                  >
                    {compact ? (
                      <span className="compact-line">{task.title} · {formatTime(block.startAt)}</span>
                    ) : (
                      <><strong>{task.title}</strong><span>{formatTime(block.startAt)}</span></>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WorkloadHeatmap({
  events,
  tasks,
  plan,
}: {
  events: FixedEvent[];
  tasks: FlexibleTask[];
  plan: Plan;
}) {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const heatSlots = Array.from(
    { length: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) / HEAT_SLOT_MINUTES },
    (_, index) => DISPLAY_START_MINUTES + index * HEAT_SLOT_MINUTES,
  );
  const hours = calendarHourMarks();
  const cells = DEMO_DATES.flatMap((date, dayIndex) =>
    heatSlots.map((slotStart) => ({
      date,
      dayIndex,
      slotStart,
      workload: workloadForSlot(
        date,
        slotStart,
        HEAT_SLOT_MINUTES,
        events,
        taskById,
        plan,
      ),
    })),
  );
  const peak = cells.reduce(
    (current, cell) =>
      cell.workload.intensity > current.workload.intensity ? cell : current,
    cells[0],
  );

  return (
    <div className="heatmap-aligned">
      <div
        className="week-scroll calendar-scroll-window"
        aria-label="Weekly workload intensity by weekday and time"
        style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
      >
        <div className="week-grid heatmap-week-grid" role="grid">
          <div className="corner-label">CDT</div>
          {DEMO_DATES.map((date, index) => (
            <div className="day-heading" key={date} role="columnheader">
              <span>{DAY_LABELS[index]}</span>
              <strong>{Number(date.slice(-2))}</strong>
            </div>
          ))}
          <div className="time-rail" style={{ height: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}>
            {hours.map((hour) => (
              <span
                className="time-label"
                key={hour}
                style={{ top: (hour * 60 - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
              >
                {formatCalendarHour(hour)}
              </span>
            ))}
          </div>
          {DEMO_DATES.map((date, dayIndex) => (
            <div
              className="day-track heatmap-track"
              key={date}
              role="row"
              style={{ height: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span
                  aria-hidden="true"
                  className="hour-line"
                  key={hour}
                  style={{ top: (hour * 60 - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
                />
              ))}
              {cells
                .filter((cell) => cell.date === date)
                .map(({ slotStart, workload }) => {
                  const details = workload.labels.length
                    ? workload.labels.join(", ")
                    : "Open capacity";
                  const accessibleLabel = `${DAY_LABELS[dayIndex]} ${formatMinuteOfDay(slotStart)} to ${formatMinuteOfDay(slotStart + HEAT_SLOT_MINUTES)}: intensity ${workload.intensity} of 255, ${workload.occupiedMinutes} minutes occupied. ${details}.`;
                  return (
                    <div
                      aria-label={accessibleLabel}
                      className="calendar-heat-cell"
                      data-intensity={workload.intensity}
                      key={slotStart}
                      role="gridcell"
                      style={{
                        backgroundColor: heatColor(workload.intensity),
                        height: HEAT_SLOT_MINUTES * PIXELS_PER_MINUTE,
                        top: (slotStart - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
                      }}
                      tabIndex={workload.intensity > 0 ? 0 : undefined}
                      title={accessibleLabel}
                    />
                  );
                })}
            </div>
          ))}
        </div>
      </div>
      <p className="heatmap-insight">
        <strong>Peak:</strong> {DAY_LABELS[peak.dayIndex]} at {formatMinuteOfDay(peak.slotStart)} · {peak.workload.intensity}/255
        <span>{peak.workload.labels.join(", ")}</span>
      </p>
    </div>
  );
}

function ScheduleList({
  events,
  tasks,
  plan,
}: {
  events: FixedEvent[];
  tasks: FlexibleTask[];
  plan: Plan;
}) {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const rows = [
    ...events.map((event) => ({
      id: event.id,
      title: event.title,
      startAt: event.startAt,
      endAt: event.endAt,
      kind: `Fixed · ${sourceLabels[event.source.kind]}`,
    })),
    ...plan.blocks.flatMap((block) => {
      const task = taskById.get(block.taskId);
      return task
        ? [
            {
              id: block.id,
              title: task.title,
              startAt: block.startAt,
              endAt: block.endAt,
              kind: `${task.priority[0].toUpperCase()}${task.priority.slice(1)} · Planned`,
            },
          ]
        : [];
    }),
  ].sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));

  return (
    <details className="schedule-list">
      <summary>View an accessible schedule list</summary>
      <ol>
        {rows.map((row) => (
          <li key={row.id}>
            <time dateTime={row.startAt}>
              {new Intl.DateTimeFormat("en-US", {
                timeZone: "America/Chicago",
                weekday: "short",
              }).format(new Date(row.startAt))}{" "}
              · {formatTime(row.startAt)}–{formatTime(row.endAt)}
            </time>
            <strong>{row.title}</strong>
            <span>{row.kind}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}

function EstimateCard({
  draft,
  onConfirm,
}: {
  draft: ImportedTaskDraft;
  onConfirm: (task: FlexibleTask) => void;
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
      earliestStartAt: "2026-09-14T08:00:00-05:00",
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
        <span>Due Wed · 9:00 AM</span>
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

function toLocalInput(value: string | null) {
  if (!value) return "";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

function demoLocalIso(value: string) {
  return new Date(`${value}:00-05:00`).toISOString();
}

type EditableTask = {
  title: string;
  earliestStartAt: string;
  deadlineAt: string;
  estimatedMinutes: string;
  priority: "" | Priority;
  splittingAllowed: "" | "true" | "false";
  minimumBlockMinutes: string;
  preferredLocation: "" | NonNullable<FlexibleTask["preferredLocation"]>;
};

const defaultEditableTask: EditableTask = {
  title: "",
  earliestStartAt: "2026-09-14T08:00",
  deadlineAt: "2026-09-18T18:00",
  estimatedMinutes: "120",
  priority: "should",
  splittingAllowed: "true",
  minimumBlockMinutes: "60",
  preferredLocation: "home",
};

function editableFromClaude(draft: ClaudeTaskDraft): EditableTask {
  return {
    title: draft.title ?? "",
    earliestStartAt: toLocalInput(draft.earliestStartAt),
    deadlineAt: toLocalInput(draft.deadlineAt),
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
  taskNumber,
  onAdd,
}: {
  context: TaskDraftContext;
  initialEditable?: EditableTask;
  taskNumber: number;
  onAdd: (task: FlexibleTask) => void;
}) {
  const [studentText, setStudentText] = useState(
    initialEditable
      ? ""
      : "Study for Thursday's database exam for 3 hours. This is a must-do task and I can split it into 60-minute blocks.",
  );
  const [editable, setEditable] = useState<EditableTask>(
    initialEditable ?? defaultEditableTask,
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
      const response = await fetch("/api/claude/task-draft", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: studentText, context }),
      });
      const result = (await response.json()) as ParsedTaskDraft & { message?: string };
      if (!response.ok) throw new Error(result.message ?? "The AI service could not parse this task.");
      setEditable(editableFromClaude(result.draft));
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
        error instanceof Error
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

    onAdd({
      id: `manual-${taskNumber}`,
      title: editable.title,
      earliestStartAt: editable.earliestStartAt
        ? demoLocalIso(editable.earliestStartAt)
        : context.horizonStartAt,
      deadlineAt: demoLocalIso(editable.deadlineAt),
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

function TaskComposerDialog({
  context,
  initialEditable,
  onAdd,
  onClose,
  taskNumber,
}: {
  context: TaskDraftContext;
  initialEditable?: EditableTask;
  onAdd: (task: FlexibleTask) => void;
  onClose: () => void;
  taskNumber: number;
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
          {initialEditable
            ? "The clicked time is the earliest start. Confirm the effort and deadline; LoadLens will then rebuild the week around the new task."
            : "Describe a task or complete the fields manually. LoadLens will replan only after you confirm it."}
        </p>
        <TaskComposer
          context={context}
          initialEditable={initialEditable}
          onAdd={onAdd}
          taskNumber={taskNumber}
        />
      </section>
    </div>
  );
}

function CalendarItemEditor({
  target,
  onClose,
  onDeleteTask,
  onDiscuss,
  onSaveEvent,
  onSaveTask,
}: {
  target: CalendarEditTarget;
  onClose: () => void;
  onDeleteTask: (id: string) => void;
  onDiscuss: (target: CalendarEditTarget) => void;
  onSaveEvent: (event: FixedEvent) => void;
  onSaveTask: (task: FlexibleTask) => void;
}) {
  const item = target.kind === "event" ? target.event : target.task;
  const [title, setTitle] = useState(item.title);
  const [startAt, setStartAt] = useState(
    toLocalInput(target.kind === "event" ? target.event.startAt : target.task.earliestStartAt),
  );
  const [endAt, setEndAt] = useState(
    toLocalInput(target.kind === "event" ? target.event.endAt : target.task.deadlineAt),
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
    const nextStart = demoLocalIso(startAt);
    const nextEnd = demoLocalIso(endAt);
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

function ClaudeScheduleCard({
  generationAttempts,
  plan,
  explanation,
  message,
  qualityScore,
  state,
  planningMethod,
}: {
  generationAttempts: number | null;
  plan: Plan;
  explanation: ClaudeScheduleNarrative | null;
  message: string;
  qualityScore: number | null;
  state: "loading" | "ready" | "fallback";
  planningMethod: PlanningMethod;
}) {
  return (
    <section className="rail-card explanation-card" data-testid="claude-schedule-card">
      <div className="claude-card-heading">
        <span className="section-kicker">
          {state === "ready"
            ? "AI-generated · constraints validated"
            : state === "loading"
              ? "Preparing AI proposal"
              : "Local scheduler · constraints validated"}
        </span>
        {qualityScore !== null && <span className="quality-score">Quality {qualityScore}</span>}
      </div>
      <h2>How does this plan fit your week?</h2>
      <p className="deterministic-summary">{planSummary(plan)}</p>
      <p className="deterministic-summary"><b>Load balance:</b> {loadBalanceSummary(plan)}</p>
      {explanation ? (
        <div className="claude-explanation">
          <span className={`explanation-verdict ${plan.feasibility}`}>
            {statusLabel(plan)}
          </span>
          <strong>{explanation.headline}</strong>
          <p>{explanation.summary}</p>
          <h3>Plan checks</h3>
          <ul>{explanation.whyThisPlan.map((item) => <li key={item}>{item}</li>)}</ul>
          {explanation.tradeoffs.length > 0 && (
            <>
              <h3>Tradeoffs</h3>
              <ul>{explanation.tradeoffs.map((item) => <li key={item}>{item}</li>)}</ul>
            </>
          )}
          <p><b>Consider:</b> {explanation.nextStep}</p>
        </div>
      ) : state === "loading" ? (
        <div className="claude-loading" role="status">
          <i aria-hidden="true" />
          <p>The AI service is generating the schedule and its plan review. LoadLens will show it only after every block passes validation.</p>
        </div>
      ) : (
        <p className={`inline-message ${planningMethod === "deterministic" ? "local" : "error"}`} role="status">{message}</p>
      )}
      <small>
        {state === "ready" && generationAttempts
          ? `The AI generated every placement. LoadLens validated the complete result${generationAttempts > 1 ? " after one guided repair" : " on the first pass"}.`
          : planningMethod === "deterministic"
            ? "The local scheduler works without an AI call and validates deadlines, availability, non-overlap, daily limits, and workload balance."
            : "The AI service receives confirmed tasks and derived free windows. LoadLens validates every returned placement before display."}
      </small>
    </section>
  );
}

export function LoadLensApp() {
  const scenario = useMemo(() => createDemoScenario(), []);
  const [settings, setSettings] = useState(scenario.settings);
  const [coreFixedEvents, setCoreFixedEvents] = useState(scenario.coreFixedEvents);
  const [routineExceptions, setRoutineExceptions] = useState<RoutineExceptions>({});
  const fixedEvents = useMemo(
    () => deriveDemoFixedEvents(coreFixedEvents, routineExceptions),
    [coreFixedEvents, routineExceptions],
  );
  const [tasks, setTasks] = useState(scenario.tasks);
  const [drafts, setDrafts] = useState(scenario.drafts);
  const [plan, setPlan] = useState(() =>
    buildPlan({
      fixedEvents: scenario.fixedEvents,
      tasks: scenario.tasks,
      availability: scenario.availability,
      settings: scenario.settings,
    }),
  );
  const [acceptedPlan, setAcceptedPlan] = useState<Plan | null>(null);
  const [claudeState, setClaudeState] = useState<"loading" | "ready" | "fallback">("loading");
  const [claudeExplanation, setClaudeExplanation] = useState<ClaudeScheduleNarrative | null>(null);
  const [claudeMessage, setClaudeMessage] = useState("");
  const [claudeQualityScore, setClaudeQualityScore] = useState<number | null>(null);
  const [claudeGenerationAttempts, setClaudeGenerationAttempts] = useState<number | null>(null);
  const [alternativeReferenceBlocks, setAlternativeReferenceBlocks] = useState<Plan["blocks"]>([]);
  const [planSource, setPlanSource] = useState<"deterministic" | "claude">("deterministic");
  const [planningMethod, setPlanningMethod] = useState<PlanningMethod>("claude");
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskFormSeed, setTaskFormSeed] = useState<EditableTask | null>(null);
  const [taskFormVersion, setTaskFormVersion] = useState(0);
  const [workspaceView, setWorkspaceView] = useState<"week" | "courses">("week");
  const [calendarView, setCalendarView] = useState<"schedule" | "heatmap">("schedule");
  const [editingTarget, setEditingTarget] = useState<CalendarEditTarget | null>(null);
  const [proposalAttempt, setProposalAttempt] = useState(0);
  const [persistenceReady, setPersistenceReady] = useState(false);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>("loading");
  const [claudeRequestEnabled, setClaudeRequestEnabled] = useState(false);
  const [coachSessions, setCoachSessions] = useState(createCoachSessions);
  const [coachOpen, setCoachOpen] = useState(false);
  const coachOriginRef = useRef<HTMLButtonElement | null>(null);
  const weeklyCoachButtonRef = useRef<HTMLButtonElement | null>(null);

  const dispatchCoach = useCallback((
    planner: CoachPlanner,
    action: CoachSessionAction,
  ) => {
    setCoachSessions((current) => ({
      ...current,
      [planner]: reduceCoachSession(current[planner], action),
    }));
  }, []);

  const closeCoach = useCallback(() => {
    setCoachOpen(false);
    window.setTimeout(() => {
      const origin = coachOriginRef.current;
      if (origin?.isConnected) origin.focus();
      else weeklyCoachButtonRef.current?.focus();
    }, 0);
  }, []);

  function reconcileWeeklyCoachTarget() {
    const current = coachSessions.weekly.selectedTarget;
    const reconciled = reconcileCoachSelectedTarget(
      current,
      buildWeeklyCoachContext(currentWeeklyCoachState()).items,
    );
    if (
      reconciled?.id !== current?.id ||
      reconciled?.kind !== current?.kind ||
      reconciled?.name !== current?.name
    ) {
      dispatchCoach("weekly", { type: "select-target", target: reconciled });
    }
    return reconciled;
  }

  function openCoach(trigger: HTMLButtonElement) {
    reconcileWeeklyCoachTarget();
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  function openCoachFromContextualPrompt(
    trigger: HTMLButtonElement,
    prompt: string,
  ) {
    reconcileWeeklyCoachTarget();
    contextualPromptSessionActions(prompt).forEach((action) =>
      dispatchCoach("weekly", action),
    );
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  function openCoachForTarget(target: CalendarEditTarget) {
    const item = target.kind === "event" ? target.event : target.task;
    dispatchCoach("weekly", {
      type: "select-target",
      target: {
        id: item.id,
        kind: target.kind === "event" ? "fixed-event" : "flexible-task",
        name: item.title,
      },
    });
    coachOriginRef.current = weeklyCoachButtonRef.current;
    setEditingTarget(null);
    setCoachOpen(true);
  }

  function currentWeeklyCoachState(): WeeklyCoachState {
    return {
      fixedEvents,
      tasks,
      availability: scenario.availability,
      settings,
      plan,
    };
  }

  async function requestWeeklyCoach(
    message: string,
    session: CoachSession,
  ): Promise<CoachSuccessfulResponse | CoachError> {
    try {
      const state = currentWeeklyCoachState();
      const contextItems = buildWeeklyCoachContext(state).items;
      const selectedTarget = resolveCoachConversationTarget(
        session.selectedTarget,
        message,
        session.messages,
        contextItems,
      );
      if (
        selectedTarget?.id !== session.selectedTarget?.id ||
        selectedTarget?.kind !== session.selectedTarget?.kind ||
        selectedTarget?.name !== session.selectedTarget?.name
      ) {
        dispatchCoach("weekly", { type: "select-target", target: selectedTarget });
      }
      const response = await fetchWithTimeout("/api/claude/coach", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          planner: "weekly",
          message,
          recentMessages: session.messages.map(({ role, text }) => ({ role, text })),
          selectedTarget: selectedTarget
            ? { id: selectedTarget.id, kind: selectedTarget.kind }
            : null,
          state,
        }),
      }, 20_000);
      const result = await response.json() as CoachSuccessfulResponse | CoachError;
      if (
        !result ||
        !["answer", "clarification", "change_proposal", "limitation", "error"].includes(result.type)
      ) {
        throw new Error("Invalid Coach response");
      }
      return result;
    } catch {
      return {
        type: "error",
        message: "LoadLens Coach could not reach the AI service. Your calendar is unchanged, and the local scheduler remains available.",
        retryable: true,
      };
    }
  }

  useEffect(() => {
    let cancelled = false;

    async function restoreSavedState() {
      try {
        const saved = await loadPlannerState<WeeklyPlannerSnapshot>("weekly");
        if (cancelled) return;
        if (isWeeklyPlannerSnapshot(saved)) {
          const savedPlanNeedsAChange = saved.plan.feasibility === "infeasible";
          setSettings(saved.settings);
          setCoreFixedEvents(saved.coreFixedEvents);
          setRoutineExceptions(saved.routineExceptions);
          setTasks(saved.tasks);
          setDrafts(saved.drafts);
          setPlan(saved.plan);
          setAcceptedPlan(saved.acceptedPlan);
          setPlanSource(savedPlanNeedsAChange ? "deterministic" : saved.planSource);
          setPlanningMethod("claude");
          setClaudeExplanation(savedPlanNeedsAChange ? null : saved.claudeExplanation);
          setClaudeQualityScore(savedPlanNeedsAChange ? null : saved.claudeQualityScore);
          setClaudeGenerationAttempts(savedPlanNeedsAChange ? null : saved.claudeGenerationAttempts);
          setWorkspaceView(saved.workspaceView ?? "week");
          const savedClaudePlanIsReady =
            !savedPlanNeedsAChange && saved.planSource === "claude" && saved.claudeExplanation;
          setClaudeState(savedClaudePlanIsReady ? "ready" : savedPlanNeedsAChange ? "fallback" : "loading");
          if (savedPlanNeedsAChange) {
            setClaudeMessage(
              "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.",
            );
          } else if (!savedClaudePlanIsReady) {
            setClaudeMessage("");
            setClaudeRequestEnabled(true);
          }
        } else {
          setClaudeRequestEnabled(true);
        }
        setPersistenceStatus("saved");
      } catch {
        if (cancelled) return;
        setPersistenceStatus("error");
        setClaudeRequestEnabled(true);
      } finally {
        if (!cancelled) setPersistenceReady(true);
      }
    }

    restoreSavedState();
    return () => {
      cancelled = true;
    };
  }, []);

  function replan(
    nextTasks = tasks,
    nextEvents = fixedEvents,
    nextSettings = settings,
    method: PlanningMethod = planningMethod,
  ) {
    dispatchCoach("weekly", { type: "set-undo", undo: null });
    const proposal = buildPlan({
      fixedEvents: nextEvents,
      tasks: nextTasks,
      availability: scenario.availability,
      settings: nextSettings,
    });
    setPlan(proposal);
    setPlanSource("deterministic");
    const canAskClaude = method === "claude" && proposal.feasibility !== "infeasible";
    setClaudeState(canAskClaude ? "loading" : "fallback");
    setClaudeExplanation(null);
    setClaudeMessage(
      proposal.feasibility === "infeasible"
        ? "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan."
        : method === "deterministic"
          ? "Using the local scheduler. It works without AI and keeps every placement subject to LoadLens validation."
          : "",
    );
    setClaudeQualityScore(null);
    setClaudeGenerationAttempts(null);
    setAlternativeReferenceBlocks([]);
    setProposalAttempt(0);
    setClaudeRequestEnabled(canAskClaude);
  }

  function changePlanningMethod(method: PlanningMethod) {
    setPlanningMethod(method);
    replan(tasks, fixedEvents, settings, method);
  }

  function commitWeeklyCoachAction(
    nextState: WeeklyCoachState,
    action: WeeklyCoachAction,
  ) {
    if (action.itemKind === "flexible-task") {
      setTasks(nextState.tasks);
      replan(nextState.tasks, fixedEvents);
      return;
    }

    let nextEvents: FixedEvent[];
    if (action.targetId.startsWith("routine-")) {
      const nextExceptions: RoutineExceptions = {
        ...routineExceptions,
        [action.targetId]: action.after,
      };
      setRoutineExceptions(nextExceptions);
      nextEvents = deriveDemoFixedEvents(coreFixedEvents, nextExceptions);
    } else {
      const existingIndex = coreFixedEvents.findIndex(
        (event) => event.id === action.targetId,
      );
      const nextCoreEvents = action.after === null
        ? coreFixedEvents.filter((event) => event.id !== action.targetId)
        : existingIndex >= 0
          ? coreFixedEvents.map((event, index) =>
              index === existingIndex ? action.after as FixedEvent : event,
            )
          : [...coreFixedEvents, action.after];
      setCoreFixedEvents(nextCoreEvents);
      nextEvents = deriveDemoFixedEvents(nextCoreEvents, routineExceptions);
    }
    replan(tasks, nextEvents);
  }

  function applyCoachProposal(
    proposal: CoachChangeProposal,
  ): CoachUndoOpportunity {
    const applied = applyValidatedWeeklyCoachProposal(
      currentWeeklyCoachState(),
      proposal,
    );
    commitWeeklyCoachAction(applied.nextState, proposal.action as WeeklyCoachAction);
    return {
      id: `undo-${proposal.id}`,
      label: `Undo ${proposal.target.displayName}`,
      action: applied.undoAction,
    };
  }

  function undoCoachChange(undo: CoachUndoOpportunity) {
    if (!undo.action || undo.action.planner !== "weekly") {
      throw new Error("No Weekly Planner action is available to undo");
    }
    const nextState = undoWeeklyCoachProposal(
      currentWeeklyCoachState(),
      undo.action,
    );
    commitWeeklyCoachAction(nextState, undo.action);
  }

  function changeWorkRhythm(workRhythm: WorkRhythm) {
    const nextSettings = { ...settings, workRhythm };
    setSettings(nextSettings);
    replan(tasks, fixedEvents, nextSettings);
  }

  useEffect(() => {
    if (!persistenceReady || !claudeRequestEnabled) return;
    let cancelled = false;
    const input: SchedulingInput = {
      fixedEvents,
      tasks,
      availability: scenario.availability,
      settings,
    };
    const fallback = buildPlan(input);
    if (fallback.feasibility === "infeasible") {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setPlan(fallback);
        setPlanSource("deterministic");
        setClaudeExplanation(null);
        setClaudeQualityScore(null);
        setClaudeGenerationAttempts(null);
        setClaudeState("fallback");
        setClaudeMessage(
          "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.",
        );
        setClaudeRequestEnabled(false);
      });
      return () => {
        cancelled = true;
      };
    }
    requestClaudeProposal(
      input,
      fallback.inputFingerprint,
      proposalAttempt,
      alternativeReferenceBlocks,
    )
      .then((result) => {
        if (cancelled) return;
        setPlan(result.plan);
        setPlanSource("claude");
        setClaudeExplanation(result.explanation);
        setClaudeQualityScore(result.quality.score);
        setClaudeGenerationAttempts(result.generationAttempts);
        setClaudeState("ready");
        setClaudeRequestEnabled(false);
      })
      .catch(() => {
        if (cancelled) return;
        setPlan(fallback);
        setPlanSource("deterministic");
        setClaudeMessage(
          "The AI service could not complete this request. LoadLens is showing a validated local fallback; AI + validation remains selected so you can retry when ready.",
        );
        setClaudeState("fallback");
        setClaudeRequestEnabled(false);
      });

    return () => {
      cancelled = true;
    };
  }, [alternativeReferenceBlocks, claudeRequestEnabled, fixedEvents, persistenceReady, proposalAttempt, scenario.availability, settings, tasks]);

  useEffect(() => {
    if (!persistenceReady) return;
    const snapshot: WeeklyPlannerSnapshot = {
      settings,
      coreFixedEvents,
      routineExceptions,
      tasks,
      drafts,
      plan,
      acceptedPlan,
      planSource,
      claudeExplanation,
      claudeQualityScore,
      claudeGenerationAttempts,
      workspaceView,
    };
    const timeout = window.setTimeout(() => {
      setPersistenceStatus("saving");
      savePlannerState("weekly", snapshot)
        .then(() => setPersistenceStatus("saved"))
        .catch(() => setPersistenceStatus("error"));
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [acceptedPlan, claudeExplanation, claudeGenerationAttempts, claudeQualityScore, coreFixedEvents, drafts, persistenceReady, plan, planSource, routineExceptions, settings, tasks, workspaceView]);

  function confirmDraft(task: FlexibleTask) {
    const nextTasks = [...tasks, task];
    setTasks(nextTasks);
    setDrafts((current) => current.filter((draft) => draft.id !== task.id));
    replan(nextTasks, fixedEvents);
  }

  function addPersonalTask(task: FlexibleTask) {
    const nextTasks = [...tasks, task];
    setTasks(nextTasks);
    setShowTaskForm(false);
    replan(nextTasks, fixedEvents);
  }

  function openTaskForm(initialEditable?: EditableTask) {
    setTaskFormSeed(initialEditable ?? null);
    setTaskFormVersion((current) => current + 1);
    setShowTaskForm(true);
  }

  function slotLocalDateTime(date: string, startMinute: number) {
    const hour = Math.floor(startMinute / 60).toString().padStart(2, "0");
    const minute = (startMinute % 60).toString().padStart(2, "0");
    return `${date}T${hour}:${minute}`;
  }

  function canCreateTaskAt(date: string, startMinute: number) {
    const startAt = demoLocalIso(slotLocalDateTime(date, startMinute));
    return Date.parse(startAt) >= Date.parse(settings.horizonStartAt) &&
      Date.parse(startAt) < Date.parse(settings.horizonEndAt);
  }

  function startTaskAtCalendarSlot(date: string, startMinute: number) {
    const earliestStartAt = slotLocalDateTime(date, startMinute);
    const startMs = Date.parse(demoLocalIso(earliestStartAt));
    const deadlineMs = Math.min(
      startMs + 24 * 60 * 60 * 1000,
      Date.parse(settings.horizonEndAt),
    );
    const availableMinutes = Math.max(
      15,
      Math.floor((deadlineMs - startMs) / (15 * 60_000)) * 15,
    );
    const estimatedMinutes = Math.min(60, availableMinutes);
    openTaskForm({
      ...defaultEditableTask,
      title: "",
      earliestStartAt,
      deadlineAt: toLocalInput(new Date(deadlineMs).toISOString()),
      estimatedMinutes: String(estimatedMinutes),
      splittingAllowed: "false",
      minimumBlockMinutes: String(Math.min(30, estimatedMinutes)),
      preferredLocation: "",
    });
  }

  function saveCalendarEvent(updated: FixedEvent) {
    let nextEvents: FixedEvent[];
    if (isRoutineEvent(updated)) {
      const nextExceptions = { ...routineExceptions, [updated.id]: updated };
      setRoutineExceptions(nextExceptions);
      nextEvents = deriveDemoFixedEvents(coreFixedEvents, nextExceptions);
    } else {
      const nextCoreEvents = coreFixedEvents.map((event) =>
        event.id === updated.id ? updated : event,
      );
      setCoreFixedEvents(nextCoreEvents);
      nextEvents = deriveDemoFixedEvents(nextCoreEvents, routineExceptions);
    }
    setEditingTarget(null);
    replan(tasks, nextEvents);
  }

  function saveFlexibleTask(updated: FlexibleTask) {
    const nextTasks = tasks.map((task) => task.id === updated.id ? updated : task);
    setTasks(nextTasks);
    setEditingTarget(null);
    replan(nextTasks, fixedEvents);
  }

  function deleteFlexibleTask(id: string) {
    const task = tasks.find((candidate) => candidate.id === id);
    if (!task || task.source.kind !== "manual") return;

    const nextTasks = tasks.filter((candidate) => candidate.id !== id);
    setTasks(nextTasks);
    setEditingTarget(null);
    if (coachSessions.weekly.selectedTarget?.id === id) {
      dispatchCoach("weekly", { type: "select-target", target: null });
    }
    replan(nextTasks, fixedEvents);
  }

  function requestAlternativePlan() {
    if (planningMethod === "deterministic") {
      changePlanningMethod("claude");
      return;
    }
    setClaudeState("loading");
    setClaudeExplanation(null);
    setClaudeMessage("");
    setClaudeQualityScore(null);
    setClaudeGenerationAttempts(null);
    setAlternativeReferenceBlocks(plan.blocks);
    setProposalAttempt((current) => current + 1);
    setClaudeRequestEnabled(true);
  }

  async function resetWeeklyPlanner() {
    try {
      setPersistenceStatus("saving");
      await clearPlannerState("weekly");
      window.location.reload();
    } catch {
      setPersistenceStatus("error");
    }
  }

  const unscheduledTasks = plan.unscheduled.map((item) => ({
    ...item,
    task: tasks.find((task) => task.id === item.taskId),
  }));
  const proposalIsAccepted = acceptedPlan?.id === plan.id;
  const isReplacementProposal = acceptedPlan !== null && !proposalIsAccepted;
  const weeklyContextualCard = useMemo(
    () => selectWeeklyContextualPrompt(buildWeeklyCoachContext({
      fixedEvents,
      tasks,
      availability: scenario.availability,
      settings,
      plan,
    })),
    [fixedEvents, plan, scenario.availability, settings, tasks],
  );

  return (
    <main>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="LoadLens home">
          <span className="brand-mark" aria-hidden="true">
            <span className="brand-lens">
              <i /><i /><i /><i />
            </span>
          </span>
          <span className="brand-wordmark"><span>Load</span><strong>Lens</strong></span>
        </a>
        <nav className="workspace-switcher" aria-label="Planner views">
          <button
            aria-pressed={workspaceView === "week"}
            className={workspaceView === "week" ? "active" : ""}
            onClick={() => setWorkspaceView("week")}
            type="button"
          >
            Weekly planner
          </button>
          <button
            aria-pressed={workspaceView === "courses"}
            className={workspaceView === "courses" ? "active" : ""}
            onClick={() => setWorkspaceView("courses")}
            type="button"
          >
            Course planner
          </button>
        </nav>
        <div className="topbar-actions">
          {workspaceView === "week" && (
            <>
              <span className={`storage-status ${persistenceStatus}`} role="status">
                <i /> {persistenceLabels[persistenceStatus]}
              </span>
              <button className="reset-data-button" onClick={resetWeeklyPlanner} type="button">
                Reset weekly data
              </button>
            </>
          )}
          <span className="demo-badge"><i /> Sample data</span>
        </div>
      </header>

      {editingTarget && (
        <CalendarItemEditor
          key={`${editingTarget.kind}-${editingTarget.kind === "event" ? editingTarget.event.id : editingTarget.task.id}`}
          onClose={() => setEditingTarget(null)}
          onDeleteTask={deleteFlexibleTask}
          onDiscuss={openCoachForTarget}
          onSaveEvent={saveCalendarEvent}
          onSaveTask={saveFlexibleTask}
          target={editingTarget}
        />
      )}

      {workspaceView === "week" && (
        <LoadLensCoach
          isOpen={coachOpen}
          onApplyProposal={applyCoachProposal}
          onClose={closeCoach}
          onDispatch={(action) => dispatchCoach("weekly", action)}
          onRequest={requestWeeklyCoach}
          onUndo={undoCoachChange}
          planner="weekly"
          session={coachSessions.weekly}
        />
      )}

      {workspaceView === "courses" ? (
        <CoursePlanner
          coachSession={coachSessions.courses}
          onCoachDispatch={(action) => dispatchCoach("courses", action)}
        />
      ) : (
      <section className="page-shell" id="top" data-testid="weekly-planner">
        <div className="intro-row">
          <div>
            <p className="eyebrow">September 14–20 · America/Chicago</p>
            <h1>Is this week actually doable?</h1>
            <p className="intro-copy">
              LoadLens turns classes, deadlines, and personal commitments into an honest capacity plan.
            </p>
          </div>
          <div className="intro-side-stack">
            <div className={`status-panel ${plan.feasibility}`}>
              <div>
                <span className="status-kicker">Weekly feasibility</span>
                <strong>{statusLabel(plan)}</strong>
              </div>
              <p>{planSummary(plan)}</p>
            </div>
            <ContextualCoachCard
              card={weeklyContextualCard}
              onAsk={openCoachFromContextualPrompt}
            />
          </div>
        </div>

        <section className="metric-grid" aria-label="Planning metrics">
          <article>
            <span>Flexible work placed</span>
            <strong>{formatDuration(plan.metrics.scheduledMinutes)}</strong>
            <small>Across confirmed tasks</small>
          </article>
          <article>
            <span>Weekly breathing room</span>
            <strong>{formatDuration(plan.metrics.reservedMinutes)}</strong>
            <small>{settings.capacityReservePercent}% intentionally left open for delays</small>
          </article>
          <article>
            <span>Must-do unscheduled</span>
            <strong>{formatDuration(plan.metrics.unscheduledMustMinutes)}</strong>
            <small>{plan.metrics.unscheduledMustMinutes ? "Needs a tradeoff" : "Nothing hidden"}</small>
          </article>
          <article>
            <span>Workload balance gap</span>
            <strong>{formatDuration(plan.metrics.dailyFlexibleLoadSpreadMinutes)}</strong>
            <small>Between the heaviest and lightest planned days · peak {formatDuration(plan.metrics.peakDailyFlexibleMinutes)}</small>
          </article>
        </section>

        {showTaskForm && (
          <TaskComposerDialog
            key={taskFormVersion}
            context={{
              timezone: settings.timezone,
              horizonStartAt: settings.horizonStartAt,
              horizonEndAt: settings.horizonEndAt,
            }}
            initialEditable={taskFormSeed ?? undefined}
            onAdd={addPersonalTask}
            onClose={() => setShowTaskForm(false)}
            taskNumber={tasks.length + 1}
          />
        )}

        <div className="workspace-grid">
          <section className="calendar-card">
            <div className="section-heading">
              <div>
                <span className="section-kicker">
                    {calendarView === "heatmap"
                      ? "30-minute effort signal"
                      : planSource === "claude"
                      ? "AI-generated · constraints validated"
                      : "Validated fallback proposal"}
                </span>
                <h2>{calendarView === "heatmap" ? "Weekly workload intensity" : "Your capacity map"}</h2>
                {calendarView === "heatmap" ? (
                  <p className="section-description">
                    Weekdays remain in columns and time runs vertically. Darker half-hour cells indicate greater workload intensity.
                  </p>
                ) : (
                  <p className="section-description">
                    Click an open half-hour space to add a flexible task. LoadLens replans after you confirm it.
                  </p>
                )}
              </div>
              <div className="calendar-controls">
                <div className="calendar-toolbar">
                  <div className="calendar-action-row">
                    <label className="work-rhythm-control">
                      <span>Work rhythm</span>
                      <select
                        aria-label="Preferred work rhythm"
                        onChange={(event) => changeWorkRhythm(event.target.value as WorkRhythm)}
                        value={settings.workRhythm}
                      >
                        <option value="flexible">Flexible</option>
                        <option value="early-bird">Early bird</option>
                        <option value="night-owl">Night owl</option>
                      </select>
                    </label>
                    <label className="planning-method-control">
                      <span>Planning method</span>
                      <select
                        aria-label="Planning method"
                        onChange={(event) => changePlanningMethod(event.target.value as PlanningMethod)}
                        value={planningMethod}
                      >
                        <option value="claude">AI + validation</option>
                        <option value="deterministic">Local scheduler</option>
                      </select>
                      <small>Local works without AI</small>
                    </label>
                    <button
                      aria-label={planningMethod === "deterministic" ? "Try AI planning" : "Try another plan"}
                      className="ghost-button"
                      disabled={claudeState === "loading"}
                      onClick={requestAlternativePlan}
                      type="button"
                    >
                      {claudeState === "loading"
                        ? "Planning…"
                        : planningMethod === "deterministic"
                          ? "✦ Try AI"
                          : "↻ Try another plan"}
                    </button>
                    <button
                      className="coach-open-button"
                      onClick={(event) => openCoach(event.currentTarget)}
                      ref={weeklyCoachButtonRef}
                      type="button"
                    >
                      <span aria-hidden="true">✦</span> Ask LoadLens
                    </button>
                    <button className="primary-button" onClick={() => openTaskForm()} type="button">
                      + Add task
                    </button>
                  </div>
                  <div className="view-toggle" aria-label="Calendar display">
                    <button
                      aria-pressed={calendarView === "schedule"}
                      className={calendarView === "schedule" ? "active" : ""}
                      onClick={() => setCalendarView("schedule")}
                      type="button"
                    >
                      Schedule
                    </button>
                    <button
                      aria-pressed={calendarView === "heatmap"}
                      className={calendarView === "heatmap" ? "active" : ""}
                      data-testid="heatmap-toggle"
                      onClick={() => setCalendarView("heatmap")}
                      type="button"
                    >
                      Workload heatmap
                    </button>
                  </div>
                </div>
                {calendarView === "schedule" ? (
                  <div className="legend" aria-label="Calendar legend">
                    <span><i className="legend-fixed" /> Fixed</span>
                    <span><i className="legend-must" /> Must</span>
                    <span><i className="legend-should" /> Should</span>
                    <span><i className="legend-could" /> Could</span>
                  </div>
                ) : (
                  <div className="heat-scale" role="img" aria-label="Continuous workload intensity scale from 0 rest to 255 peak effort">
                    <div className="heat-scale-bar" aria-hidden="true" />
                    <div className="heat-scale-labels">
                      <span><b>0</b> Rest</span>
                      <span><b>128</b> Focus</span>
                      <span><b>255</b> Peak</span>
                    </div>
                    <small>Duration × effort</small>
                  </div>
                )}
              </div>
            </div>
            {calendarView === "heatmap" ? (
              <WorkloadHeatmap
                events={fixedEvents}
                plan={plan}
                tasks={tasks}
              />
            ) : (
              <WeekGrid
                canCreateAt={canCreateTaskAt}
                events={fixedEvents}
                onCreateAt={startTaskAtCalendarSlot}
                onEditEvent={(event) => setEditingTarget({ kind: "event", event })}
                onEditTask={(task) => setEditingTarget({ kind: "task", task })}
                plan={plan}
                tasks={tasks}
              />
            )}
            <ScheduleList events={fixedEvents} tasks={tasks} plan={plan} />
          </section>

          <section className="planning-rail" aria-labelledby="plan-review-title">
            <div className="plan-review-heading">
              <div>
                <span className="section-kicker">Review and decide</span>
                <h2 id="plan-review-title">Review this schedule</h2>
              </div>
              <p>Check what fits, what needs attention, and how well the proposal matches your preferred work rhythm.</p>
            </div>
            <ClaudeScheduleCard
              generationAttempts={claudeGenerationAttempts}
              explanation={claudeExplanation}
              message={claudeMessage}
              plan={plan}
              qualityScore={claudeQualityScore}
              state={claudeState}
              planningMethod={planningMethod}
            />
            <section className="accept-card">
              <div>
                <span className="section-kicker">Save choice</span>
                <h2>
                  {proposalIsAccepted
                    ? "Current schedule saved"
                    : isReplacementProposal
                      ? "Save this replacement?"
                      : "Save this schedule?"}
                </h2>
                <p>
                  {proposalIsAccepted
                    ? "LoadLens will keep this as your chosen schedule until you save a different proposal."
                    : isReplacementProposal
                      ? `Your saved schedule stays unchanged until you confirm this replacement. ${replacementSummary(plan, acceptedPlan)}`
                      : "Marks this version as the schedule you chose, so later replans can be compared with it. This does not register courses or update Canvas."}
                </p>
              </div>
              <button
                className={proposalIsAccepted ? "accepted-button" : "primary-button save-plan-button"}
                disabled={proposalIsAccepted}
                onClick={() => setAcceptedPlan({ ...plan, status: "accepted" })}
                type="button"
              >
                {proposalIsAccepted
                  ? "✓ Saved"
                  : isReplacementProposal
                    ? "Save replacement"
                    : "Save schedule"}
              </button>
            </section>
            <section className="rail-card preference-card">
              <span className="section-kicker">Personal preference</span>
              <h2>{workRhythmLabels[settings.workRhythm]}</h2>
              <p>
                LoadLens favors this time of day after satisfying deadlines and load balance. It never schedules outside your available hours.
              </p>
              {settings.workRhythm !== "flexible" && (
                <small>
                  {plan.metrics.workRhythmViolations
                    ? `${plan.metrics.workRhythmViolations} block${plan.metrics.workRhythmViolations === 1 ? "" : "s"} fall outside this rhythm while remaining within availability and deadline rules.`
                    : "Every flexible-work block matches this rhythm."}
                </small>
              )}
            </section>
            <section className="rail-card estimate-review-card">
              <div className="section-heading compact">
                <div>
                  <span className="section-kicker">Estimate needed</span>
                  <h2>Before planning</h2>
                </div>
                <span className="count-badge">{drafts.length}</span>
              </div>
              {drafts.length ? (
                drafts.map((draft) => (
                  <EstimateCard draft={draft} key={draft.id} onConfirm={confirmDraft} />
                ))
              ) : (
                <div className="empty-state">
                  <span aria-hidden="true">✓</span>
                  <strong>All estimates confirmed</strong>
                  <p>Every imported deadline now has enough information to schedule.</p>
                </div>
              )}
            </section>

            <section className="rail-card tradeoffs-review-card">
              <div className="section-heading compact">
                <div>
                  <span className="section-kicker">Tradeoffs</span>
                  <h2>What needs attention</h2>
                </div>
              </div>
              {unscheduledTasks.length ? (
                <div className="unscheduled-list">
                  {unscheduledTasks.map((item) => (
                    <article key={item.taskId}>
                      <span className={`priority-dot ${item.task?.priority}`} />
                      <div>
                        <strong>{item.task?.title}</strong>
                        <p>{formatDuration(item.remainingMinutes)} cannot fit before its deadline.</p>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <div className="empty-state quiet">
                  <span aria-hidden="true">↗</span>
                  <strong>No required work is hidden</strong>
                  <p>Could-do tasks may remain optional, but required work has a place.</p>
                </div>
              )}
            </section>

          </section>
        </div>

        <section className="source-strip">
          <div>
            <span className="section-kicker">Transparent sources</span>
            <h2>Every item says where it came from.</h2>
          </div>
          <div className="source-list">
            {Object.entries(sourceLabels).map(([key, label]) => (
              <span key={key}><i className={`source-dot ${key}`} />{label}</span>
            ))}
          </div>
          <p>Course and Canvas records are sample data in this prototype.</p>
        </section>
      </section>
      )}
    </main>
  );
}
