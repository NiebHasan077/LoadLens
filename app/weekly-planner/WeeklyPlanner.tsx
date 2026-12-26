import { useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { weekRangeLabel } from "@/lib/loadlens/calendar-display";
import { buildWeeklyCoachContext } from "@/lib/loadlens/coach-context";
import { selectWeeklyContextualPrompt } from "@/lib/loadlens/contextual-prompts";
import { deadlinesLeftOut, draftsByDeadline } from "@/lib/loadlens/later-work";
import { AccountCard, AccountNews } from "../Account";
import { AiConsentCard, useAiConsent } from "../AiConsent";
import { ContextualCoachCard } from "../ContextualCoachCard";
import { PlannerCopy } from "../PlannerCopy";
import { sourceLabels } from "./calendar";
import { CalendarCard, type CalendarView } from "./CalendarCard";
import { CanvasNewsCard } from "./CanvasNews";
import type { CalendarEditTarget } from "./CalendarItemEditor";
import { canCreateTaskAt, taskAtSlot } from "./new-task";
import { PlanReviewCard } from "./PlanReviewCard";
import { PlanMetrics, PlanStatus } from "./PlanSummary";
import { verdictOn } from "./plan-text";
import { AcceptPlanCard, TaskEstimatesCard, TradeoffsCard } from "./ReviewRail";
import { SetupGuide } from "./SetupGuide";
import { EmptyNextWeekCard, EndedWeekCard, NewWeekCard } from "./StartingWeek";
import { UndoNotice } from "./UndoNotice";
import type { CanvasCalendar } from "./useCanvasCalendar";
import { useSetupGuide } from "./useSetupGuide";
import type { WeeklyCoach } from "./useWeeklyCoach";
import type { WeeklyPlannerState } from "./useWeeklyPlanner";
import { WeekChoice } from "./WeekChoice";
import { WeekDialogs, type WeekDialog } from "./WeekDialogs";
import { WorkRhythmCard } from "./WorkRhythm";

/** The Weekly Planner's page: the week, its plan, and what the student should decide about it. */
export function WeeklyPlanner({
  calendarView,
  canvas,
  coach,
  onCalendarViewChange,
  planner,
}: {
  calendarView: CalendarView;
  canvas: CanvasCalendar;
  coach: WeeklyCoach;
  onCalendarViewChange: (view: CalendarView) => void;
  planner: WeeklyPlannerState;
}) {
  const [dialog, setDialog] = useState<WeekDialog | null>(null);
  const estimatesRef = useRef<HTMLElement>(null);
  const planWithAiRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const { isAvailable: hasAi, withConsent } = useAiConsent();
  const guide = useSetupGuide(planner, canvas.school !== null);
  const { aiPlan, availability, fixedEvents, nextSlot, plan, planNow, planStartAt, settings, tasks, week } = planner;

  // A new task can start from now on, not at the start of a week in progress.
  const newTaskContext = {
    timezone: settings.timezone,
    horizonStartAt: planStartAt,
    horizonEndAt: settings.horizonEndAt,
  };
  const edit = (target: CalendarEditTarget) => setDialog({ kind: "edit", target });

  /** Opens the import with what is new in Canvas, where the planner has found something. */
  function openImport() {
    const { news } = canvas;
    setDialog({ kind: "import", canvasText: news?.kind === "entries" ? news.text : undefined });
    if (news) canvas.endNews();
  }

  /**
   * For a button that goes away with what it does: the focus goes on from the
   * week's title. The page stays where it is for a button that is always in view.
   */
  function goOnFromTheTitle(change: () => void, options?: FocusOptions) {
    flushSync(change);
    titleRef.current?.focus(options);
  }

  /**
   * The button for this goes away with the AI plan, so the focus moves on to
   * the one that asks for an AI plan. That is off until a request has ended.
   */
  function showLocalPlan() {
    flushSync(aiPlan.returnToLocalPlan);
    planWithAiRef.current?.focus();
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

  const verdict = verdictOn(planNow, {
    hasWork: tasks.length > 0,
    isEmpty: planner.isEmpty,
    isNextWeek: planner.isNextWeek,
    leftOut: deadlinesLeftOut(planner.drafts, settings, planStartAt),
    workRhythm: settings.workRhythm,
  });

  return (
    <section className="page-shell" id="top" data-testid="weekly-planner">
      {dialog && (
        <WeekDialogs
          canvas={canvas}
          dialog={dialog}
          newTaskContext={newTaskContext}
          onClose={() => setDialog(null)}
          onDiscuss={coach.openCoachForTarget}
          planner={planner}
        />
      )}

      <div className="intro-row">
        <div>
          {!planner.isDemo && !planner.isCurrentWeekOver && (
            <WeekChoice
              isNextWeek={planner.isNextWeek}
              onNextWeek={planner.showNextWeek}
              onThisWeek={planner.showThisWeek}
            />
          )}
          <p className="eyebrow">{weekRangeLabel(week)}</p>
          <h1 ref={titleRef} tabIndex={-1}>Is {planner.isNextWeek ? "next" : "this"} week actually doable?</h1>
          <p className="intro-copy">
            {planner.isNextWeek
              ? "It begins with your classes, your work shifts, and the work that this week has no time for. Whatever you change here, this week’s plan stays as it is."
              : "LoadLens turns classes, deadlines, and personal commitments into an honest capacity plan."}
          </p>
        </div>
        <div className="intro-side-stack">
          <PlanStatus {...verdict} />
          {!planner.isEmpty && (
            <ContextualCoachCard
              card={weeklyContextualCard}
              onAsk={coach.openCoachFromContextualPrompt}
            />
          )}
        </div>
      </div>

      <AccountNews planner="weekly" />
      {planner.handover && !planner.isNextWeek && (
        <NewWeekCard handover={planner.handover} onClose={() => goOnFromTheTitle(planner.hideHandover)} />
      )}
      <div role="status">
        {canvas.news && <CanvasNewsCard news={canvas.news} onClose={canvas.endNews} onShow={openImport} />}
      </div>
      {planner.isCurrentWeekOver ? (
        <EndedWeekCard isNextPlanned={planner.hasNextWeek} onStartNewWeek={() => goOnFromTheTitle(planner.startNewWeek)} />
      ) : canvas.news ? null : guide.isOpen ? (
        <SetupGuide
          estimatesNeeded={draftsByDeadline(planner.drafts, settings).soon.length}
          guide={guide}
          onAddClass={() => setDialog({ kind: "event" })}
          onAddTask={() => setDialog({ kind: "task" })}
          onClose={planner.isEmpty ? null : () => goOnFromTheTitle(guide.close)}
          onEstimate={() => estimatesRef.current?.focus()}
          onImport={openImport}
          onLoadDemoWeek={planner.hasOwnWork ? null : () => goOnFromTheTitle(planner.loadDemoWeek)}
        />
      ) : planner.isNextWeek && planner.isEmpty && (
        <EmptyNextWeekCard onAddTask={() => setDialog({ kind: "task" })} onImport={openImport} />
      )}

      <PlanMetrics
        isUnderWay={planStartAt !== settings.horizonStartAt}
        plan={planNow}
        settings={settings}
      />

      <div className="workspace-grid">
        <CalendarCard
          aiPlan={aiPlan}
          calendarView={calendarView}
          canCreateAt={(date, startMinute) => canCreateTaskAt(newTaskContext, date, startMinute)}
          coachButtonRef={coach.weeklyCoachButtonRef}
          events={fixedEvents}
          hasWorkLeft={planner.hasWorkLeft}
          isCanvasConnected={canvas.school !== null}
          onAddEvent={() => setDialog({ kind: "event" })}
          onAddTask={() => setDialog({ kind: "task" })}
          onAskCoach={coach.openCoach}
          onCalendarViewChange={onCalendarViewChange}
          onCreateAt={(date, startMinute) =>
            setDialog({ kind: "task", seed: taskAtSlot(newTaskContext, date, startMinute) })}
          onEditEvent={(event) => edit({ kind: "event", event })}
          onEditTask={(task, startedBlock) => edit({ kind: "task", task, startedBlock })}
          onImport={openImport}
          onPlanWithAi={() => withConsent(aiPlan.request)}
          onReadSyllabus={hasAi ? () => setDialog({ kind: "syllabus" }) : null}
          onUseLocalPlan={showLocalPlan}
          onWorkRhythmChange={guide.chooseRhythm}
          plan={plan}
          planWithAiRef={planWithAiRef}
          startedBefore={planner.startedBefore}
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
          <PlanReviewCard
            comparison={aiPlan.comparison}
            hasStartedWork={planner.hasStartedWork}
            onUseLocalPlan={showLocalPlan}
            plan={plan}
            planNow={planNow}
            settings={settings}
          />
          <AcceptPlanCard
            acceptedPlan={planner.acceptedPlan}
            onAccept={planner.acceptPlan}
            plan={plan}
          />
          <WorkRhythmCard plan={planNow} workRhythm={settings.workRhythm} />
          <TaskEstimatesCard
            cardRef={estimatesRef}
            drafts={planner.drafts}
            onConfirm={planner.confirmDraft}
            onRemove={planner.removeDraft}
            settings={settings}
          />
          <TradeoffsCard
            events={fixedEvents}
            interruptions={planner.interruptions}
            mealsMissed={planner.mealsMissed}
            onEdit={edit}
            onEndBlock={planner.endBlockAt}
            plan={planNow}
            settings={settings}
            tasks={tasks}
          />
        </section>
      </div>

      <AccountCard />
      <PlannerCopy
        contents={planner.hasNextWeek ? "week and the next one" : "week"}
        hasOwnWork={planner.hasOwnWork}
        onLoad={(copy) => {
          guide.close();
          planner.loadCopy(copy);
        }}
        planner="weekly"
        state={planner.savedSnapshot}
        status={planner.persistenceStatus}
      />
      <AiConsentCard />
      <div role="status">
        {planner.undo && planner.persistenceStatus !== "outdated" && (
          <UndoNotice
            onClose={() => goOnFromTheTitle(planner.dropUndo, { preventScroll: true })}
            onUndo={() => goOnFromTheTitle(planner.undoLastChange, { preventScroll: true })}
            undo={planner.undo}
          />
        )}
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
        {planner.isDemo && <p>Course and Canvas records are sample data in this prototype.</p>}
      </section>
    </section>
  );
}
