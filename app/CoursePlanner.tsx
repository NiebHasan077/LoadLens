"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { LoadLensCoach } from "./LoadLensCoach";
import { ContextualCoachCard } from "./ContextualCoachCard";
import {
  analyzeCoursePlan,
  courseWorkloadForSlot,
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
  WEEKDAY_NAMES,
  type CourseSection,
  type WeeklyCommitment,
  type WeeklyEffort,
  type WeeklyMeeting,
  type WeekdayIndex,
} from "@/lib/loadlens/course-planner";
import {
  clearPlannerState,
  isCoursePlannerSnapshot,
  loadPlannerState,
  savePlannerState,
  type CoursePlannerSnapshot,
  type PersistenceStatus,
} from "@/lib/loadlens/persistence";
import {
  reconcileCoachSelectedTarget,
  type CoachSession,
  type CoachSessionAction,
  type CoachUndoOpportunity,
  resolveCoachConversationTarget,
} from "@/lib/loadlens/coach-session";
import type { CoachError } from "@/lib/loadlens/coach-contracts";
import type {
  CoachChangeProposal,
  CoachSuccessfulResponse,
} from "@/lib/loadlens/coach-response";
import {
  buildCourseCoachContext,
  type CourseCoachState,
} from "@/lib/loadlens/coach-context";
import type { CourseCoachAction } from "@/lib/loadlens/coach-actions";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import {
  applyCourseCoachProposal,
  undoCourseCoachProposal,
} from "@/lib/loadlens/coach-courses";
import {
  contextualPromptSessionActions,
  selectCourseContextualPrompt,
} from "@/lib/loadlens/contextual-prompts";
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  CALENDAR_VISIBLE_MINUTES,
  LATEST_EDITABLE_MINUTE,
  calendarHourMarks,
  formatCalendarHour,
  formatCalendarMinute,
} from "@/lib/loadlens/calendar-display";

const DISPLAY_START = CALENDAR_START_MINUTE;
const DISPLAY_END = CALENDAR_END_MINUTE;
const PIXELS_PER_MINUTE = 0.8;
const CALENDAR_HEADER_HEIGHT = 62;
const CALENDAR_VIEWPORT_HEIGHT =
  CALENDAR_HEADER_HEIGHT + CALENDAR_VISIBLE_MINUTES * PIXELS_PER_MINUTE;
const HEAT_SLOT_MINUTES = 30;
const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri"];

const persistenceLabels: Record<PersistenceStatus, string> = {
  loading: "Loading saved draft…",
  saving: "Saving…",
  saved: "Draft saved",
  error: "Storage unavailable",
};

const emptyTaskDraft = {
  title: "",
  days: [] as WeekdayIndex[],
  startTime: "16:00",
  endTime: "17:00",
  effort: "moderate" as WeeklyEffort,
};

type WeeklyTaskDraft = typeof emptyTaskDraft;

type CourseCalendarTarget =
  | { kind: "create"; draft: WeeklyTaskDraft }
  | { kind: "commitment"; commitment: WeeklyCommitment }
  | { kind: "course"; course: CourseSection; meeting: WeeklyMeeting };

const commonTaskTemplates: Array<{
  label: string;
  description: string;
  accent: string;
  draft: WeeklyTaskDraft;
}> = [
  {
    label: "Commute",
    description: "Weekday travel",
    accent: "↗",
    draft: {
      title: "Commute to campus",
      days: [0, 1, 2, 3, 4],
      startTime: "08:00",
      endTime: "08:30",
      effort: "light",
    },
  },
  {
    label: "Lunch",
    description: "Flexible midday break",
    accent: "◐",
    draft: {
      title: "Lunch",
      days: [0, 1, 2, 3, 4],
      startTime: "12:00",
      endTime: "12:30",
      effort: "light",
    },
  },
  {
    label: "Sports",
    description: "Two afternoons",
    accent: "●",
    draft: {
      title: "Afternoon sports",
      days: [1, 3],
      startTime: "16:00",
      endTime: "17:30",
      effort: "moderate",
    },
  },
  {
    label: "Campus job",
    description: "Recurring work shift",
    accent: "◆",
    draft: {
      title: "Campus job",
      days: [0, 2, 4],
      startTime: "14:00",
      endTime: "16:00",
      effort: "high",
    },
  },
  {
    label: "Study block",
    description: "Evening focus time",
    accent: "✦",
    draft: {
      title: "Study block",
      days: [1, 3],
      startTime: "18:00",
      endTime: "19:30",
      effort: "high",
    },
  },
  {
    label: "Club meeting",
    description: "Weekly activity",
    accent: "◎",
    draft: {
      title: "Club meeting",
      days: [2],
      startTime: "17:00",
      endTime: "18:00",
      effort: "moderate",
    },
  },
];

function formatMinute(minute: number) {
  return formatCalendarMinute(minute);
}

function minuteToTimeInput(minute: number) {
  const safeMinute = Math.min(LATEST_EDITABLE_MINUTE, Math.max(0, minute));
  const hour = Math.floor(safeMinute / 60);
  const minutes = safeMinute % 60;
  return `${hour.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

function draftFromCommitment(commitment: WeeklyCommitment): WeeklyTaskDraft {
  const firstMeeting = commitment.meetings[0];
  return {
    title: commitment.title,
    days: commitment.meetings.map((meeting) => meeting.day).sort(),
    startTime: minuteToTimeInput(firstMeeting.startMinute),
    endTime: minuteToTimeInput(firstMeeting.endMinute),
    effort: commitment.effort,
  };
}

function meetingSummary(course: CourseSection) {
  const groups = new Map<string, string[]>();
  course.meetings.forEach((meeting) => {
    const time = `${formatMinute(meeting.startMinute)}–${formatMinute(meeting.endMinute)}`;
    groups.set(time, [...(groups.get(time) ?? []), DAY_SHORT[meeting.day]]);
  });
  return [...groups.entries()]
    .map(([time, days]) => `${days.join("/")} · ${time}`)
    .join("; ");
}

function blockStyle(meeting: WeeklyMeeting) {
  return {
    top: (meeting.startMinute - DISPLAY_START) * PIXELS_PER_MINUTE,
    height: Math.max(
      22,
      (meeting.endMinute - meeting.startMinute) * PIXELS_PER_MINUTE,
    ),
  };
}

function CourseWeek({
  selectedCourses,
  commitments,
  conflictingIds,
  onCreateAt,
  onOpenCommitment,
  onOpenCourse,
}: {
  selectedCourses: CourseSection[];
  commitments: WeeklyCommitment[];
  conflictingIds: Set<string>;
  onCreateAt: (day: WeekdayIndex, startMinute: number) => void;
  onOpenCommitment: (commitment: WeeklyCommitment) => void;
  onOpenCourse: (course: CourseSection, meeting: WeeklyMeeting) => void;
}) {
  const hours = calendarHourMarks();
  const clickableSlots = Array.from(
    { length: (DISPLAY_END - DISPLAY_START) / 30 },
    (_, index) => DISPLAY_START + index * 30,
  );

  return (
    <div
      className="course-week-scroll calendar-scroll-window"
      aria-label="Draft semester course schedule"
      style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
    >
      <div className="course-week-grid">
        <div className="corner-label">CDT</div>
        {DAY_SHORT.map((day) => <div className="course-day-heading" key={day}>{day}</div>)}
        <div
          className="time-rail"
          style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}
        >
          {hours.map((hour) => (
            <span
              className="time-label"
              key={hour}
              style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }}
            >
              {formatCalendarHour(hour)}
            </span>
          ))}
        </div>
        {DAY_SHORT.map((_, day) => {
          const courseMeetings = selectedCourses.flatMap((course, courseIndex) =>
            course.meetings
              .filter((meeting) => meeting.day === day)
              .map((meeting) => ({ course, courseIndex, meeting })),
          );
          const dayCommitments = commitments.flatMap((commitment) =>
            commitment.meetings
              .filter((meeting) => meeting.day === day)
              .map((meeting) => ({ commitment, meeting })),
          );
          const dayOwners = [
            ...courseMeetings.map(({ course, meeting }) => ({ id: course.id, meeting })),
            ...dayCommitments.map(({ commitment, meeting }) => ({ id: commitment.id, meeting })),
          ];
          const overlapStyleFor = (id: string, meeting: WeeklyMeeting) => {
            const overlapping = dayOwners
              .filter(
                (candidate) =>
                  candidate.meeting.startMinute < meeting.endMinute &&
                  meeting.startMinute < candidate.meeting.endMinute,
              )
              .sort((left, right) => left.id.localeCompare(right.id));
            const overlapIndex = overlapping.findIndex((candidate) => candidate.id === id);
            return overlapping.length > 1
              ? {
                  left: `calc(${overlapIndex / overlapping.length * 100}% + 3px)`,
                  right: `calc(${(overlapping.length - overlapIndex - 1) / overlapping.length * 100}% + 3px)`,
                }
              : {};
          };
          return (
            <div
              className="course-day-track"
              key={day}
              style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span
                  aria-hidden="true"
                  className="hour-line"
                  key={hour}
                  style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }}
                />
              ))}
              {clickableSlots.map((slotStart) => (
                <button
                  aria-label={`Add a task on ${WEEKDAY_NAMES[day]} at ${formatMinute(slotStart)}`}
                  className="course-slot-button"
                  key={slotStart}
                  onClick={() => onCreateAt(day as WeekdayIndex, slotStart)}
                  style={{
                    height: 30 * PIXELS_PER_MINUTE,
                    top: (slotStart - DISPLAY_START) * PIXELS_PER_MINUTE,
                  }}
                  title={`Add task · ${WEEKDAY_NAMES[day]} at ${formatMinute(slotStart)}`}
                  type="button"
                />
              ))}
              {dayCommitments.map(({ commitment, meeting }) => {
                const compact = meeting.endMinute - meeting.startMinute <= 45;
                return (
                  <button
                    aria-label={`${commitment.title}, ${formatMinute(meeting.startMinute)} to ${formatMinute(meeting.endMinute)}, fixed commitment`}
                    className={`course-block commitment effort-${commitment.effort} ${compact ? "compact" : ""} ${conflictingIds.has(commitment.id) ? "conflict" : ""}`}
                    key={`${commitment.id}-${meeting.startMinute}`}
                    onClick={() => onOpenCommitment(commitment)}
                    style={{ ...blockStyle(meeting), ...overlapStyleFor(commitment.id, meeting) }}
                    title={`${commitment.title}. Click to view or edit.`}
                    type="button"
                  >
                    <strong>{commitment.title}</strong>
                    <span>{formatMinute(meeting.startMinute)}</span>
                  </button>
                );
              })}
              {courseMeetings.map(({ course, courseIndex, meeting }) => {
                return (
                  <button
                    aria-label={`${course.code} ${course.title}, ${formatMinute(meeting.startMinute)} to ${formatMinute(meeting.endMinute)}${conflictingIds.has(course.id) ? ", has a conflict" : ""}`}
                    className={`course-block selected course-${courseIndex % 4} ${conflictingIds.has(course.id) ? "conflict" : ""}`}
                    key={`${course.id}-${meeting.day}-${meeting.startMinute}`}
                    onClick={() => onOpenCourse(course, meeting)}
                    style={{ ...blockStyle(meeting), ...overlapStyleFor(course.id, meeting) }}
                    title={`${course.code} ${course.title}. Click for course details.`}
                    type="button"
                  >
                    <strong>{course.code}</strong>
                    <span>{course.title}</span>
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

function CourseCalendarDialog({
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

function CourseWorkloadHeatmap({
  selectedCourses,
  commitments,
}: {
  selectedCourses: CourseSection[];
  commitments: WeeklyCommitment[];
}) {
  const hours = calendarHourMarks();
  const slots = Array.from(
    { length: (DISPLAY_END - DISPLAY_START) / HEAT_SLOT_MINUTES },
    (_, index) => DISPLAY_START + index * HEAT_SLOT_MINUTES,
  );
  const cells = ([0, 1, 2, 3, 4] as WeekdayIndex[]).flatMap((day) =>
    slots.map((slotStart) => ({
      day,
      slotStart,
      workload: courseWorkloadForSlot(
        day,
        slotStart,
        HEAT_SLOT_MINUTES,
        selectedCourses,
        commitments,
      ),
    })),
  );
  const peak = cells.reduce((current, cell) =>
    cell.workload.intensity > current.workload.intensity ? cell : current,
  );

  return (
    <div className="course-heatmap-aligned">
      <div
        className="course-week-scroll calendar-scroll-window"
        aria-label="Draft semester workload heatmap"
        style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
      >
        <div className="course-week-grid" role="grid">
          <div className="corner-label">CDT</div>
          {DAY_SHORT.map((day) => <div className="course-day-heading" key={day} role="columnheader">{day}</div>)}
          <div className="time-rail" style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}>
            {hours.map((hour) => (
              <span className="time-label" key={hour} style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }}>
                {formatCalendarHour(hour)}
              </span>
            ))}
          </div>
          {DAY_SHORT.map((_, day) => (
            <div
              className="course-day-track course-heat-track"
              key={day}
              role="row"
              style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span aria-hidden="true" className="hour-line" key={hour} style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }} />
              ))}
              {cells.filter((cell) => cell.day === day).map(({ slotStart, workload }) => {
                const details = workload.labels.length ? workload.labels.join(", ") : "Open capacity";
                const label = `${DAY_SHORT[day]} ${formatMinute(slotStart)} to ${formatMinute(slotStart + HEAT_SLOT_MINUTES)}: intensity ${workload.intensity} of 255. ${details}.`;
                return (
                  <div
                    aria-label={label}
                    className="course-heat-cell"
                    key={slotStart}
                    role="gridcell"
                    style={{
                      backgroundColor: heatColor(workload.intensity),
                      height: HEAT_SLOT_MINUTES * PIXELS_PER_MINUTE,
                      top: (slotStart - DISPLAY_START) * PIXELS_PER_MINUTE,
                    }}
                    tabIndex={workload.intensity > 0 ? 0 : undefined}
                    title={label}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p className="course-heatmap-insight">
        <strong>Peak:</strong> {DAY_SHORT[peak.day]} at {formatMinute(peak.slotStart)} · {peak.workload.intensity}/255
        <span>{peak.workload.labels.join(", ") || "Open capacity"}</span>
      </p>
    </div>
  );
}

function timeToMinute(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

export function CoursePlanner({
  coachSession,
  onCoachDispatch,
}: {
  coachSession: CoachSession;
  onCoachDispatch: (action: CoachSessionAction) => void;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>([
    ...defaultSelectedCourseIds,
  ]);
  const [commitments, setCommitments] = useState<WeeklyCommitment[]>(
    demoWeeklyCommitments.map((commitment) => ({ ...commitment })),
  );
  const [calendarView, setCalendarView] = useState<"schedule" | "heatmap">("schedule");
  const [calendarTarget, setCalendarTarget] = useState<CourseCalendarTarget | null>(null);
  const [persistenceReady, setPersistenceReady] = useState(false);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>("loading");
  const [coachOpen, setCoachOpen] = useState(false);
  const coachOriginRef = useRef<HTMLButtonElement | null>(null);
  const courseCoachButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function restoreSavedState() {
      try {
        const saved = await loadPlannerState<CoursePlannerSnapshot>("courses");
        if (cancelled) return;
        if (isCoursePlannerSnapshot(saved)) {
          setSelectedIds(saved.selectedIds);
          setCommitments(saved.commitments);
        }
        setPersistenceStatus("saved");
      } catch {
        if (!cancelled) setPersistenceStatus("error");
      } finally {
        if (!cancelled) setPersistenceReady(true);
      }
    }

    restoreSavedState();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!persistenceReady) return;
    const snapshot: CoursePlannerSnapshot = { selectedIds, commitments };
    const timeout = window.setTimeout(() => {
      setPersistenceStatus("saving");
      savePlannerState("courses", snapshot)
        .then(() => setPersistenceStatus("saved"))
        .catch(() => setPersistenceStatus("error"));
    }, 350);
    return () => window.clearTimeout(timeout);
  }, [commitments, persistenceReady, selectedIds]);
  const selectedCourses = useMemo(
    () => demoCourseSections.filter((course) => selectedIds.includes(course.id)),
    [selectedIds],
  );
  const analysis = useMemo(
    () => analyzeCoursePlan(selectedCourses, commitments),
    [selectedCourses, commitments],
  );
  const allNames = new Map([
    ...demoCourseSections.map((course) => [course.id, `${course.code} ${course.title}`] as const),
    ...commitments.map((item) => [item.id, item.title] as const),
  ]);
  const conflictingIds = new Set(
    analysis.conflicts.flatMap((conflict) => [conflict.leftId, conflict.rightId]),
  );
  const maximumLoad = Math.max(
    1,
    ...analysis.dailyLoad.map((day) => day.occupiedMinutes),
  );
  const courseContextualCard = useMemo(
    () => selectCourseContextualPrompt(buildCourseCoachContext({
      selectedCourses,
      commitments,
    })),
    [commitments, selectedCourses],
  );

  const closeCoach = useCallback(() => {
    setCoachOpen(false);
    window.setTimeout(() => {
      const origin = coachOriginRef.current;
      if (origin?.isConnected) origin.focus();
      else courseCoachButtonRef.current?.focus();
    }, 0);
  }, []);

  function clearCourseCoachUndo() {
    onCoachDispatch({ type: "set-undo", undo: null });
  }

  function reconcileCourseCoachTarget() {
    const current = coachSession.selectedTarget;
    const reconciled = reconcileCoachSelectedTarget(
      current,
      buildCourseCoachContext(currentCourseCoachState()).items,
    );
    if (
      reconciled?.id !== current?.id ||
      reconciled?.kind !== current?.kind ||
      reconciled?.name !== current?.name
    ) {
      onCoachDispatch({ type: "select-target", target: reconciled });
    }
    return reconciled;
  }

  function openCoach(trigger: HTMLButtonElement) {
    reconcileCourseCoachTarget();
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  function openCoachFromContextualPrompt(
    trigger: HTMLButtonElement,
    prompt: string,
  ) {
    reconcileCourseCoachTarget();
    contextualPromptSessionActions(prompt).forEach(onCoachDispatch);
    coachOriginRef.current = trigger;
    setCoachOpen(true);
  }

  function openCoachForTarget(
    target: Exclude<CourseCalendarTarget, { kind: "create" }>,
  ) {
    onCoachDispatch({
      type: "select-target",
      target: target.kind === "course"
        ? {
            id: target.course.id,
            kind: "course-section",
            name: `${target.course.code} ${target.course.title}`,
          }
        : {
            id: target.commitment.id,
            kind: "weekly-commitment",
            name: target.commitment.title,
          },
    });
    coachOriginRef.current = courseCoachButtonRef.current;
    setCalendarTarget(null);
    setCoachOpen(true);
  }

  function currentCourseCoachState(): CourseCoachState {
    return { selectedCourses, commitments };
  }

  async function requestCourseCoach(
    message: string,
    session: CoachSession,
  ): Promise<CoachSuccessfulResponse | CoachError> {
    try {
      const state = currentCourseCoachState();
      const selectedTarget = resolveCoachConversationTarget(
        session.selectedTarget,
        message,
        session.messages,
        buildCourseCoachContext(state).items,
      );
      if (
        selectedTarget?.id !== session.selectedTarget?.id ||
        selectedTarget?.kind !== session.selectedTarget?.kind ||
        selectedTarget?.name !== session.selectedTarget?.name
      ) {
        onCoachDispatch({ type: "select-target", target: selectedTarget });
      }
      const response = await fetchWithTimeout("/api/claude/coach", {
        method: "POST",
        headers: { "content-type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({
          planner: "courses",
          message,
          recentMessages: session.messages.map(({ role, text }) => ({ role, text })),
          selectedTarget: selectedTarget
            ? { id: selectedTarget.id, kind: selectedTarget.kind }
            : null,
          state,
        }),
      }, browserWaitMs("coach"));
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
        message: "LoadLens Coach could not reach the AI service. Your calendar is unchanged, and local course-planning tools remain available.",
        retryable: true,
      };
    }
  }

  function applyCoachProposal(
    proposal: CoachChangeProposal,
  ): CoachUndoOpportunity {
    const applied = applyCourseCoachProposal(currentCourseCoachState(), proposal);
    clearCourseCoachUndo();
    setCommitments(applied.nextState.commitments);
    return {
      id: `undo-${proposal.id}`,
      label: `Undo ${proposal.target.displayName}`,
      action: applied.undoAction,
    };
  }

  function undoCoachChange(undo: CoachUndoOpportunity) {
    if (!undo.action || undo.action.planner !== "courses") {
      throw new Error("No Course Planner action is available to undo");
    }
    const nextState = undoCourseCoachProposal(
      currentCourseCoachState(),
      undo.action as CourseCoachAction,
    );
    clearCourseCoachUndo();
    setCommitments(nextState.commitments);
  }

  function toggleCourse(id: string) {
    clearCourseCoachUndo();
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((courseId) => courseId !== id)
        : [...current, id],
    );
  }

  function startFromTemplate(template: WeeklyTaskDraft) {
    setCalendarTarget({
      kind: "create",
      draft: { ...template, days: [...template.days] },
    });
  }

  function startAtCalendarSlot(day: WeekdayIndex, startMinute: number) {
    setCalendarTarget({
      kind: "create",
      draft: {
        ...emptyTaskDraft,
        days: [day],
        startTime: minuteToTimeInput(startMinute),
        endTime: minuteToTimeInput(Math.min(LATEST_EDITABLE_MINUTE, startMinute + 60)),
      },
    });
  }

  function saveCalendarTask(draft: WeeklyTaskDraft) {
    clearCourseCoachUndo();
    const startMinute = timeToMinute(draft.startTime);
    const endMinute = timeToMinute(draft.endTime);
    if (calendarTarget?.kind === "commitment") {
      setCommitments((current) => current.map((commitment) =>
        commitment.id === calendarTarget.commitment.id
          ? {
              ...commitment,
              title: draft.title,
              effort: draft.effort,
              meetings: draft.days.map((day) => ({ day, startMinute, endMinute })),
            }
          : commitment,
      ));
    } else {
      setCommitments((current) => [
        ...current,
        {
          id: `student-task-${Date.now()}`,
          title: draft.title,
          effort: draft.effort,
          source: "student",
          meetings: draft.days.map((day) => ({ day, startMinute, endMinute })),
        },
      ]);
    }
    setCalendarTarget(null);
  }

  function deleteCalendarTask(id: string) {
    clearCourseCoachUndo();
    setCommitments((current) => current.filter((commitment) => commitment.id !== id));
    setCalendarTarget(null);
  }

  async function resetCoursePlanner() {
    try {
      clearCourseCoachUndo();
      setPersistenceStatus("saving");
      await clearPlannerState("courses");
      window.location.reload();
    } catch {
      setPersistenceStatus("error");
    }
  }

  const studentTasks = commitments.filter((commitment) => commitment.source === "student");

  return (
    <section className="course-planner-page" data-testid="course-planner">
      {calendarTarget && (
        <CourseCalendarDialog
          key={calendarTarget.kind === "course"
            ? `course-${calendarTarget.course.id}-${calendarTarget.meeting.day}`
            : calendarTarget.kind === "commitment"
              ? `commitment-${calendarTarget.commitment.id}`
              : `create-${calendarTarget.draft.days.join("-")}-${calendarTarget.draft.startTime}`}
          onClose={() => setCalendarTarget(null)}
          onDelete={deleteCalendarTask}
          onDiscuss={openCoachForTarget}
          onSave={saveCalendarTask}
          target={calendarTarget}
        />
      )}
      <LoadLensCoach
        isOpen={coachOpen}
        onApplyProposal={applyCoachProposal}
        onClose={closeCoach}
        onDispatch={onCoachDispatch}
        onRequest={requestCourseCoach}
        onUndo={undoCoachChange}
        planner="courses"
        session={coachSession}
      />
      <div className="course-intro">
        <div>
          <p className="eyebrow">Start-of-semester planning</p>
          <h1>Build a semester that fits your life.</h1>
          <p className="intro-copy">
            Select candidate sections, add your weekly commitments, and see conflicts,
            daily load, lunch pressure, and workload intensity before registration.
          </p>
        </div>
        <div className="course-intro-side">
          <div className={`course-verdict ${analysis.conflicts.length ? "has-conflicts" : "clear"}`}>
            <span className="status-kicker">Draft schedule</span>
            <strong>{analysis.conflicts.length ? "Conflict detected" : "No overlaps"}</strong>
            <p>
              {analysis.conflicts.length
                ? `${analysis.conflicts.length} meeting overlap${analysis.conflicts.length === 1 ? " needs" : "s need"} a different section.`
                : "Selected courses fit around the fixed commitments in this sample."}
            </p>
          </div>
          <ContextualCoachCard
            card={courseContextualCard}
            onAsk={openCoachFromContextualPrompt}
          />
        </div>
      </div>

      <div className="planner-storage-bar">
        <span className={`storage-status ${persistenceStatus}`} role="status">
          <i /> {persistenceLabels[persistenceStatus]}
        </span>
        <span>Course selections and weekly tasks are kept after refresh.</span>
        <button className="reset-data-button" onClick={resetCoursePlanner} type="button">
          Reset course draft
        </button>
      </div>

      <section className="course-metrics" aria-label="Course plan metrics">
        <article><span>Selected courses</span><strong>{analysis.selectedCourseCount}</strong></article>
        <article><span>Credits</span><strong>{analysis.selectedCredits}</strong></article>
        <article><span>Schedule conflicts</span><strong>{analysis.conflicts.length}</strong></article>
        <article>
          <span>Busiest day</span>
          <strong>{WEEKDAY_NAMES[analysis.busiestDay.day]}</strong>
          <small>{Math.round(analysis.busiestDay.occupiedMinutes / 60 * 10) / 10} occupied hours</small>
        </article>
      </section>

      <div className="course-planner-grid">
        <aside className="course-picker-card">
          <section className="common-task-library" aria-labelledby="common-task-heading">
            <div>
              <span className="section-kicker">Quick start</span>
              <h3 id="common-task-heading">Common weekly tasks</h3>
              <p>Choose one, then edit the days and time before adding it.</p>
            </div>
            <div className="common-task-options">
              {commonTaskTemplates.map((template) => (
                <button
                  key={template.label}
                  onClick={() => startFromTemplate(template.draft)}
                  type="button"
                >
                  <i aria-hidden="true">{template.accent}</i>
                  <span><strong>{template.label}</strong><small>{template.description}</small></span>
                </button>
              ))}
            </div>
          </section>
          <div className="section-heading compact">
            <div>
              <span className="section-kicker">Mock registration data</span>
              <h2>Candidate sections</h2>
            </div>
            <span className="count-badge">{selectedIds.length} selected</span>
          </div>
          <div className="course-options">
            {demoCourseSections.map((course) => {
              const selected = selectedIds.includes(course.id);
              return (
                <label className={`course-option ${selected ? "selected" : ""}`} key={course.id}>
                  <input
                    checked={selected}
                    data-testid={`course-toggle-${course.id}`}
                    onChange={() => toggleCourse(course.id)}
                    type="checkbox"
                  />
                  <span className="course-check" aria-hidden="true">{selected ? "✓" : "+"}</span>
                  <span className="course-option-copy">
                    <span><b>{course.code}</b> · Section {course.section}</span>
                    <strong>{course.title}</strong>
                    <small>{meetingSummary(course)}</small>
                  </span>
                  <span className="credit-pill">{course.credits} cr</span>
                </label>
              );
            })}
          </div>
          <p className="mock-note">Scroll to explore more sample sections. Course records remain mock data for the prototype.</p>
        </aside>

        <div className="course-plan-main">
          <section className="course-schedule-card">
            <div className="section-heading">
              <div>
                <span className="section-kicker">{calendarView === "schedule" ? "Immediate visual check" : "30-minute effort signal"}</span>
                <h2>{calendarView === "schedule" ? "Draft weekly schedule" : "Draft workload heatmap"}</h2>
                <p className="section-description">
                  {calendarView === "heatmap"
                    ? "The axes match the schedule. Darker cells combine time occupied with task effort."
                    : "Click an open time to add a task, or select any block to see its details."}
                </p>
              </div>
              <div className="course-calendar-controls">
                <button
                  className="coach-open-button"
                  onClick={(event) => openCoach(event.currentTarget)}
                  ref={courseCoachButtonRef}
                  type="button"
                >
                  <span aria-hidden="true">✦</span> Ask LoadLens
                </button>
                <button className="primary-button" onClick={() => startFromTemplate(emptyTaskDraft)} type="button">
                  + Add weekly task
                </button>
                <div className="view-toggle" aria-label="Course planner display">
                  <button aria-pressed={calendarView === "schedule"} className={calendarView === "schedule" ? "active" : ""} onClick={() => setCalendarView("schedule")} type="button">Schedule</button>
                  <button aria-pressed={calendarView === "heatmap"} className={calendarView === "heatmap" ? "active" : ""} data-testid="course-heatmap-toggle" onClick={() => setCalendarView("heatmap")} type="button">Workload heatmap</button>
                </div>
                {calendarView === "schedule" ? (
                  <div className="legend" aria-label="Course schedule legend">
                    <span><i className="legend-fixed" /> Weekly task</span>
                    <span><i className="legend-should" /> Selected course</span>
                    <span><i className="legend-conflict" /> Conflict</span>
                  </div>
                ) : (
                  <div className="heat-scale" role="img" aria-label="Continuous course-plan workload intensity from 0 to 255">
                    <div className="heat-scale-bar" aria-hidden="true" />
                    <div className="heat-scale-labels"><span><b>0</b> Rest</span><span><b>128</b> Focus</span><span><b>255</b> Peak</span></div>
                  </div>
                )}
              </div>
            </div>

            {studentTasks.length > 0 && (
              <div className="student-weekly-tasks" aria-label="Student-added weekly tasks">
                <span>Your tasks</span>
                {studentTasks.map((task) => (
                  <span className="student-task-chip" key={task.id}>{task.title} · {task.meetings.map((meeting) => DAY_SHORT[meeting.day]).join("/")}<button aria-label={`Remove ${task.title}`} onClick={() => {
                    clearCourseCoachUndo();
                    setCommitments((current) => current.filter((item) => item.id !== task.id));
                  }} type="button">×</button></span>
                ))}
              </div>
            )}

            {calendarView === "heatmap" ? (
              <CourseWorkloadHeatmap commitments={commitments} selectedCourses={selectedCourses} />
            ) : (
              <CourseWeek
                commitments={commitments}
                conflictingIds={conflictingIds}
                onCreateAt={startAtCalendarSlot}
                onOpenCommitment={(commitment) => setCalendarTarget({ kind: "commitment", commitment })}
                onOpenCourse={(course, meeting) => setCalendarTarget({ kind: "course", course, meeting })}
                selectedCourses={selectedCourses}
              />
            )}
          </section>

          <section className="course-insights-card">
            <div>
              <span className="section-kicker">Capacity and tradeoffs</span>
              <h2>What this selection means</h2>
            </div>
            <div className="daily-load-list">
              {analysis.dailyLoad.map((day) => (
                <div className="daily-load-row" key={day.day}>
                  <span>{DAY_SHORT[day.day]}</span>
                  <div><i style={{ width: `${day.occupiedMinutes / maximumLoad * 100}%` }} /></div>
                  <strong>{Math.round(day.occupiedMinutes / 6) / 10}h</strong>
                </div>
              ))}
            </div>
            <div className="course-issues">
              {analysis.conflicts.length > 0 ? (
                analysis.conflicts.map((conflict, index) => (
                  <article className="course-issue error" key={`${conflict.leftId}-${conflict.rightId}-${index}`}>
                    <strong>{WEEKDAY_NAMES[conflict.day]} overlap</strong>
                    <p>
                      {allNames.get(conflict.leftId)} conflicts with {allNames.get(conflict.rightId)} from {formatMinute(conflict.startMinute)} to {formatMinute(conflict.endMinute)}.
                    </p>
                  </article>
                ))
              ) : (
                <article className="course-issue good">
                  <strong>No meeting overlaps</strong>
                  <p>All selected sections fit around the sample work and commute commitments.</p>
                </article>
              )}
              <article className={analysis.lunchPressureDays.length ? "course-issue warning" : "course-issue good"}>
                <strong>Lunch window</strong>
                <p>
                  {analysis.lunchPressureDays.length
                    ? `Less than 30 free minutes on ${analysis.lunchPressureDays.map((day) => WEEKDAY_NAMES[day]).join(", ")}.`
                    : "Every class day keeps at least 30 free minutes between 11:30 AM and 2:00 PM."}
                </p>
              </article>
              <article className="course-issue neutral">
                <strong>Tight transitions</strong>
                <p>{analysis.tightTransitions} transition{analysis.tightTransitions === 1 ? "" : "s"} leave less than 30 minutes between commitments.</p>
              </article>
            </div>
          </section>
        </div>
      </div>
    </section>
  );
}
