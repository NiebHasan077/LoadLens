"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LoadLensCoach } from "./LoadLensCoach";
import { ContextualCoachCard } from "./ContextualCoachCard";
import {
  analyzeCoursePlan,
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
  WEEKDAY_NAMES,
  type WeeklyCommitment,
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
import { LATEST_EDITABLE_MINUTE } from "@/lib/loadlens/calendar-display";
import { DAY_SHORT, formatMinute, meetingSummary } from "./course-planner/calendar";
import { CourseWeek } from "./course-planner/CourseWeek";
import { CourseWorkloadHeatmap } from "./course-planner/CourseWorkloadHeatmap";
import {
  emptyTaskDraft,
  type WeeklyTaskDraft,
  type CourseCalendarTarget,
  minuteToTimeInput,
  timeToMinute,
} from "./course-planner/task-draft";
import { commonTaskTemplates } from "./course-planner/task-templates";
import { CourseCalendarDialog } from "./course-planner/CourseCalendarDialog";

const persistenceLabels: Record<PersistenceStatus, string> = {
  loading: "Loading saved draft…",
  saving: "Saving…",
  saved: "Draft saved",
  error: "Storage unavailable",
};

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
