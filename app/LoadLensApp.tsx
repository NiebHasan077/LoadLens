"use client";

import { useCallback, useMemo, useState } from "react";
import { CoursePlanner } from "./CoursePlanner";
import { ContextualCoachCard } from "./ContextualCoachCard";
import { LoadLensCoach } from "./LoadLensCoach";
import type {
  FixedEvent,
  FlexibleTask,
} from "@/lib/loadlens/types";
import {
  createCoachSessions,
  reduceCoachSession,
  type CoachSessionAction,
} from "@/lib/loadlens/coach-session";
import type { CoachPlanner } from "@/lib/loadlens/coach-contracts";
import { buildWeeklyCoachContext } from "@/lib/loadlens/coach-context";
import { selectWeeklyContextualPrompt } from "@/lib/loadlens/contextual-prompts";
import { sourceLabels } from "./weekly-planner/calendar";
import { weekRangeLabel } from "@/lib/loadlens/calendar-display";
import { fromLocalInput, toLocalInput } from "@/lib/loadlens/date-inputs";
import {
  EditableTask,
  defaultEditableTask,
  TaskComposerDialog,
} from "./weekly-planner/TaskComposer";
import { CalendarEditTarget, CalendarItemEditor } from "./weekly-planner/CalendarItemEditor";
import { EventComposerDialog } from "./weekly-planner/EventComposer";
import { ClaudeScheduleCard } from "./weekly-planner/ClaudeScheduleCard";
import { PlanMetrics, PlanStatus } from "./weekly-planner/PlanSummary";
import { AcceptPlanCard, TaskEstimatesCard, TradeoffsCard } from "./weekly-planner/ReviewRail";
import { WorkRhythmCard } from "./weekly-planner/WorkRhythm";
import {
  EmptyWeekCard,
  EndedWeekCard,
  NewWeekCard,
  OpeningWeek,
} from "./weekly-planner/StartingWeek";
import { useWeeklyPlanner } from "./weekly-planner/useWeeklyPlanner";
import { useWeeklyCoach } from "./weekly-planner/useWeeklyCoach";
import { type CalendarView, CalendarCard } from "./weekly-planner/CalendarCard";
import { AppHeader } from "./AppHeader";
import { OutdatedNotice } from "./OutdatedNotice";
import { useWorkspaceView } from "./useWorkspaceView";

export function LoadLensApp() {
  const [workspaceView, showView] = useWorkspaceView();
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskFormSeed, setTaskFormSeed] = useState<EditableTask | null>(null);
  const [taskFormVersion, setTaskFormVersion] = useState(0);
  const [showEventForm, setShowEventForm] = useState(false);
  const [calendarView, setCalendarView] = useState<CalendarView>("schedule");
  const [editingTarget, setEditingTarget] = useState<CalendarEditTarget | null>(null);
  const [coachSessions, setCoachSessions] = useState(createCoachSessions);

  const dispatchCoach = useCallback((
    planner: CoachPlanner,
    action: CoachSessionAction,
  ) => {
    setCoachSessions((current) => ({
      ...current,
      [planner]: reduceCoachSession(current[planner], action),
    }));
  }, []);

  const {
    acceptedPlan,
    acceptPlan,
    addEvents,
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
    deleteEvent,
    deleteTask,
    drafts,
    fixedEvents,
    handover,
    hasWorkLeft,
    hideHandover,
    isDemo,
    isEmpty,
    isOver,
    loadDemoWeek,
    mealsMissed,
    nextSlot,
    persistenceStatus,
    plan,
    planNow,
    planSource,
    planStartAt,
    ready,
    requestAiPlan,
    resetWeeklyPlanner,
    saveEvent,
    saveTask,
    settings,
    startNewWeek,
    tasks,
    week,
  } = useWeeklyPlanner({
    isShown: workspaceView === "week",
    onReplan: () => dispatchCoach("weekly", { type: "set-undo", undo: null }),
  });

  const {
    applyCoachProposal,
    closeCoach,
    coachOpen,
    openCoach,
    openCoachForTarget,
    openCoachFromContextualPrompt,
    requestWeeklyCoach,
    undoCoachChange,
    weeklyCoachButtonRef,
  } = useWeeklyCoach({
    commitWeeklyCoachAction,
    currentWeeklyCoachState,
    dispatch: (action) => dispatchCoach("weekly", action),
    weeklySession: coachSessions.weekly,
  });

  // A new task can start from now on, not at the start of a week in progress.
  const newTaskContext = {
    timezone: settings.timezone,
    horizonStartAt: planStartAt,
    horizonEndAt: settings.horizonEndAt,
  };

  function discussCalendarItem(target: CalendarEditTarget) {
    setEditingTarget(null);
    openCoachForTarget(target);
  }

  function addPersonalTask(task: FlexibleTask) {
    addTask(task);
    setShowTaskForm(false);
  }

  function addFixedEvents(events: FixedEvent[]) {
    addEvents(events);
    setShowEventForm(false);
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
    const startAt = fromLocalInput(slotLocalDateTime(date, startMinute), week.timeZone);
    return Date.parse(startAt) >= Date.parse(planStartAt) &&
      Date.parse(startAt) < Date.parse(settings.horizonEndAt);
  }

  function startTaskAtCalendarSlot(date: string, startMinute: number) {
    const earliestStartAt = slotLocalDateTime(date, startMinute);
    const startMs = Date.parse(fromLocalInput(earliestStartAt, week.timeZone));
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
      ...defaultEditableTask(newTaskContext),
      title: "",
      earliestStartAt,
      deadlineAt: toLocalInput(new Date(deadlineMs).toISOString(), week.timeZone),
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

  function deleteCalendarItem(target: CalendarEditTarget) {
    if (target.kind === "event") deleteEvent(target.event.id);
    else deleteTask(target.task.id);
    setEditingTarget(null);
  }

  const weeklyContextualCard = useMemo(
    () => selectWeeklyContextualPrompt(buildWeeklyCoachContext({
      fixedEvents,
      tasks,
      availability,
      settings,
      plan,
    }, nextSlot)),
    [availability, fixedEvents, nextSlot, plan, settings, tasks],
  );

  return (
    <main>
      <AppHeader
        onResetWeek={resetWeeklyPlanner}
        onWorkspaceViewChange={showView}
        persistenceStatus={persistenceStatus}
        showsSampleData={isDemo || workspaceView === "courses"}
        workspaceView={workspaceView}
      />
      {workspaceView === "week" && persistenceStatus === "outdated" && <OutdatedNotice shown="week" />}

      {editingTarget && (
        <CalendarItemEditor
          key={`${editingTarget.kind}-${editingTarget.kind === "event" ? editingTarget.event.id : editingTarget.task.id}`}
          onClose={() => setEditingTarget(null)}
          onDelete={deleteCalendarItem}
          onDiscuss={discussCalendarItem}
          onSaveEvent={saveCalendarEvent}
          onSaveTask={saveFlexibleTask}
          target={editingTarget}
          timeZone={week.timeZone}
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
      ) : !ready ? (
        <OpeningWeek />
      ) : (
      <section className="page-shell" id="top" data-testid="weekly-planner">
        <div className="intro-row">
          <div>
            <p className="eyebrow">{weekRangeLabel(week)}</p>
            <h1>Is this week actually doable?</h1>
            <p className="intro-copy">
              LoadLens turns classes, deadlines, and personal commitments into an honest capacity plan.
            </p>
          </div>
          <div className="intro-side-stack">
            <PlanStatus plan={planNow} />
            <ContextualCoachCard
              card={weeklyContextualCard}
              onAsk={openCoachFromContextualPrompt}
            />
          </div>
        </div>

        {handover && <NewWeekCard handover={handover} onClose={hideHandover} />}
        {isOver ? (
          <EndedWeekCard onStartNewWeek={startNewWeek} />
        ) : isEmpty && (
          <EmptyWeekCard onAddTask={() => openTaskForm()} onLoadDemoWeek={loadDemoWeek} />
        )}

        <PlanMetrics
          isUnderWay={planStartAt !== settings.horizonStartAt}
          plan={planNow}
          settings={settings}
        />

        {showTaskForm && (
          <TaskComposerDialog
            key={taskFormVersion}
            context={newTaskContext}
            initialEditable={taskFormSeed ?? undefined}
            isWeekOver={isOver}
            onAdd={addPersonalTask}
            onClose={() => setShowTaskForm(false)}
            takenTaskIds={tasks.map((task) => task.id)}
          />
        )}

        {showEventForm && (
          <EventComposerDialog
            isWeekOver={isOver}
            onAdd={addFixedEvents}
            onClose={() => setShowEventForm(false)}
            takenEventIds={fixedEvents.map((event) => event.id)}
            week={week}
          />
        )}

        <div className="workspace-grid">
          <CalendarCard
            aiPlanState={claudeState}
            calendarView={calendarView}
            canCreateAt={canCreateTaskAt}
            coachButtonRef={weeklyCoachButtonRef}
            events={fixedEvents}
            hasWorkLeft={hasWorkLeft}
            onAddEvent={() => setShowEventForm(true)}
            onAddTask={() => openTaskForm()}
            onAskCoach={openCoach}
            onCalendarViewChange={setCalendarView}
            onCreateAt={startTaskAtCalendarSlot}
            onEditEvent={(event) => setEditingTarget({ kind: "event", event })}
            onEditTask={(task) => setEditingTarget({ kind: "task", task })}
            onPlanWithAi={requestAiPlan}
            onWorkRhythmChange={changeWorkRhythm}
            plan={plan}
            planSource={planSource}
            tasks={tasks}
            week={week}
            workRhythm={settings.workRhythm}
          />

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
              plan={planNow}
              qualityScore={claudeQualityScore}
              state={claudeState}
            />
            <AcceptPlanCard
              acceptedPlan={acceptedPlan}
              onAccept={acceptPlan}
              plan={plan}
            />
            <WorkRhythmCard plan={planNow} workRhythm={settings.workRhythm} />
            <TaskEstimatesCard drafts={drafts} onConfirm={confirmDraft} settings={settings} />
            <TradeoffsCard
              events={fixedEvents}
              mealsMissed={mealsMissed}
              onEdit={setEditingTarget}
              plan={planNow}
              tasks={tasks}
              timeZone={week.timeZone}
            />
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
          {isDemo && <p>Course and Canvas records are sample data in this prototype.</p>}
        </section>
      </section>
      )}
    </main>
  );
}
