"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import { CoursePlanner } from "./CoursePlanner";
import { ContextualCoachCard } from "./ContextualCoachCard";
import { LoadLensCoach } from "./LoadLensCoach";
import { type PersistenceStatus } from "@/lib/loadlens/persistence";
import type {
  FixedEvent,
  FlexibleTask,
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
import { buildWeeklyCoachContext } from "@/lib/loadlens/coach-context";
import type { WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import {
  applyWeeklyCoachProposal as applyValidatedWeeklyCoachProposal,
  undoWeeklyCoachProposal,
} from "@/lib/loadlens/coach-weekly";
import {
  contextualPromptSessionActions,
  selectWeeklyContextualPrompt,
} from "@/lib/loadlens/contextual-prompts";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import { sourceLabels } from "./weekly-planner/calendar";
import { WeekGrid } from "./weekly-planner/WeekGrid";
import { WorkloadHeatmap } from "./weekly-planner/WorkloadHeatmap";
import { ScheduleList } from "./weekly-planner/ScheduleList";
import { toLocalInput, demoLocalIso } from "./weekly-planner/date-inputs";
import {
  EditableTask,
  defaultEditableTask,
  TaskComposerDialog,
} from "./weekly-planner/TaskComposer";
import { CalendarEditTarget, CalendarItemEditor } from "./weekly-planner/CalendarItemEditor";
import { ClaudeScheduleCard } from "./weekly-planner/ClaudeScheduleCard";
import { PlanMetrics, PlanStatus } from "./weekly-planner/PlanSummary";
import { AcceptPlanCard, TaskEstimatesCard, TradeoffsCard } from "./weekly-planner/ReviewRail";
import { WorkRhythmCard, WorkRhythmSelect } from "./weekly-planner/WorkRhythm";
import { useWeeklyPlanner } from "./weekly-planner/useWeeklyPlanner";

const persistenceLabels: Record<PersistenceStatus, string> = {
  loading: "Loading saved data…",
  saving: "Saving…",
  saved: "Changes saved",
  error: "Storage unavailable",
};

export function LoadLensApp() {
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskFormSeed, setTaskFormSeed] = useState<EditableTask | null>(null);
  const [taskFormVersion, setTaskFormVersion] = useState(0);
  const [calendarView, setCalendarView] = useState<"schedule" | "heatmap">("schedule");
  const [editingTarget, setEditingTarget] = useState<CalendarEditTarget | null>(null);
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

  const {
    acceptedPlan,
    acceptPlan,
    addTask,
    availability,
    changeWorkRhythm,
    claudeExplanation,
    claudeGenerationAttempts,
    claudeMessage,
    claudeQualityScore,
    claudeState,
    commitWeeklyCoachAction,
    confirmDraft,
    currentWeeklyCoachState,
    deleteTask,
    drafts,
    fixedEvents,
    persistenceStatus,
    plan,
    planSource,
    requestAiPlan,
    resetWeeklyPlanner,
    saveEvent,
    saveTask,
    setWorkspaceView,
    settings,
    tasks,
    workspaceView,
  } = useWeeklyPlanner({
    onReplan: () => dispatchCoach("weekly", { type: "set-undo", undo: null }),
  });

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
        message: "LoadLens Coach could not reach the AI service. Your calendar is unchanged, and the local scheduler remains available.",
        retryable: true,
      };
    }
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

  function addPersonalTask(task: FlexibleTask) {
    addTask(task);
    setShowTaskForm(false);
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
    saveEvent(updated);
    setEditingTarget(null);
  }

  function saveFlexibleTask(updated: FlexibleTask) {
    saveTask(updated);
    setEditingTarget(null);
  }

  function deleteFlexibleTask(id: string) {
    if (!deleteTask(id)) return;
    setEditingTarget(null);
    if (coachSessions.weekly.selectedTarget?.id === id) {
      dispatchCoach("weekly", { type: "select-target", target: null });
    }
  }

  const weeklyContextualCard = useMemo(
    () => selectWeeklyContextualPrompt(buildWeeklyCoachContext({
      fixedEvents,
      tasks,
      availability,
      settings,
      plan,
    })),
    [availability, fixedEvents, plan, settings, tasks],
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
            <PlanStatus plan={plan} />
            <ContextualCoachCard
              card={weeklyContextualCard}
              onAsk={openCoachFromContextualPrompt}
            />
          </div>
        </div>

        <PlanMetrics plan={plan} settings={settings} />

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
                      : "Local scheduler · constraints validated"}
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
                    <WorkRhythmSelect onChange={changeWorkRhythm} value={settings.workRhythm} />
                    <button
                      aria-label={planSource === "claude" ? "Try another AI plan" : "Plan with AI"}
                      className="ghost-button"
                      disabled={claudeState === "loading"}
                      onClick={requestAiPlan}
                      type="button"
                    >
                      {claudeState === "loading"
                        ? "Planning…"
                        : planSource === "claude"
                          ? "↻ Try another AI plan"
                          : "✦ Plan with AI"}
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
            />
            <AcceptPlanCard
              acceptedPlan={acceptedPlan}
              onAccept={acceptPlan}
              plan={plan}
            />
            <WorkRhythmCard plan={plan} workRhythm={settings.workRhythm} />
            <TaskEstimatesCard drafts={drafts} onConfirm={confirmDraft} />
            <TradeoffsCard plan={plan} tasks={tasks} />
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
