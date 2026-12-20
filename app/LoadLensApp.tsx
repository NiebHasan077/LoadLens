"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CoursePlanner } from "./CoursePlanner";
import { ContextualCoachCard } from "./ContextualCoachCard";
import { LoadLensCoach } from "./LoadLensCoach";
import type { ClaudeScheduleNarrative } from "@/lib/loadlens/claude-schedule";
import {
  createDemoScenario,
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
  Plan,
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
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import {
  AiPlanRequestError,
  aiPlanFailureMessage,
  createAiPlanRequester,
  type AiPlanResponse,
} from "@/lib/loadlens/ai-plan-request";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import { sourceLabels, formatDuration } from "./weekly-planner/calendar";
import { WeekGrid } from "./weekly-planner/WeekGrid";
import { WorkloadHeatmap } from "./weekly-planner/WorkloadHeatmap";
import { ScheduleList } from "./weekly-planner/ScheduleList";
import { toLocalInput, demoLocalIso } from "./weekly-planner/date-inputs";
import { EstimateCard } from "./weekly-planner/EstimateCard";
import {
  EditableTask,
  defaultEditableTask,
  TaskComposerDialog,
} from "./weekly-planner/TaskComposer";
import { CalendarEditTarget, CalendarItemEditor } from "./weekly-planner/CalendarItemEditor";

type AiPlanState = "idle" | "loading" | "ready" | "failed";

const LOCAL_PLAN_MESSAGE =
  "The local scheduler built this plan. It works without AI and validates every placement. Choose Plan with AI for an AI-generated schedule.";
const INFEASIBLE_PLAN_MESSAGE =
  "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.";

const requestAiPlanForWeek = createAiPlanRequester(async (body) => {
  // The browser waits a little longer than the server's whole time budget
  // for this route, so it never gives up on a request the server still runs.
  const response = await fetchWithTimeout("/api/claude/plan-proposal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }, browserWaitMs("schedule"));
  const result = await response.json() as AiPlanResponse & { message?: string; code?: string };
  if (!response.ok) {
    throw new AiPlanRequestError(
      result.message ?? "Claude could not prepare a schedule.",
      result.code ?? null,
    );
  }
  return result;
});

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

function ClaudeScheduleCard({
  generationAttempts,
  plan,
  explanation,
  message,
  qualityScore,
  state,
}: {
  generationAttempts: number | null;
  plan: Plan;
  explanation: ClaudeScheduleNarrative | null;
  message: string;
  qualityScore: number | null;
  state: AiPlanState;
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
      {explanation && state !== "loading" ? (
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
        <p className={`inline-message ${state === "failed" || plan.feasibility === "infeasible" ? "error" : "local"}`} role="status">{message}</p>
      )}
      <small>
        {state === "ready" && generationAttempts
          ? `The AI generated every placement. LoadLens validated the complete result${generationAttempts > 1 ? " after one guided repair" : " on the first pass"}.`
          : state === "loading"
            ? "The AI service receives confirmed tasks and derived free windows. LoadLens validates every returned placement before display."
            : "The local scheduler works without an AI call and validates deadlines, availability, non-overlap, daily limits, and workload balance."}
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
  const [claudeState, setClaudeState] = useState<AiPlanState>("idle");
  const [claudeExplanation, setClaudeExplanation] = useState<ClaudeScheduleNarrative | null>(null);
  const [claudeMessage, setClaudeMessage] = useState(LOCAL_PLAN_MESSAGE);
  const [claudeQualityScore, setClaudeQualityScore] = useState<number | null>(null);
  const [claudeGenerationAttempts, setClaudeGenerationAttempts] = useState<number | null>(null);
  const [alternativeReferenceBlocks, setAlternativeReferenceBlocks] = useState<Plan["blocks"]>([]);
  const [planSource, setPlanSource] = useState<"deterministic" | "claude">("deterministic");
  const [showTaskForm, setShowTaskForm] = useState(false);
  const [taskFormSeed, setTaskFormSeed] = useState<EditableTask | null>(null);
  const [taskFormVersion, setTaskFormVersion] = useState(0);
  const [workspaceView, setWorkspaceView] = useState<"week" | "courses">("week");
  const [calendarView, setCalendarView] = useState<"schedule" | "heatmap">("schedule");
  const [editingTarget, setEditingTarget] = useState<CalendarEditTarget | null>(null);
  const [proposalAttempt, setProposalAttempt] = useState(0);
  const [persistenceReady, setPersistenceReady] = useState(false);
  const [persistenceStatus, setPersistenceStatus] = useState<PersistenceStatus>("loading");
  const [aiPlanRequested, setAiPlanRequested] = useState(false);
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
          setClaudeExplanation(savedPlanNeedsAChange ? null : saved.claudeExplanation);
          setClaudeQualityScore(savedPlanNeedsAChange ? null : saved.claudeQualityScore);
          setClaudeGenerationAttempts(savedPlanNeedsAChange ? null : saved.claudeGenerationAttempts);
          setWorkspaceView(saved.workspaceView ?? "week");
          const savedClaudePlanIsReady =
            !savedPlanNeedsAChange && saved.planSource === "claude" && saved.claudeExplanation;
          setClaudeState(savedClaudePlanIsReady ? "ready" : "idle");
          setClaudeMessage(
            savedPlanNeedsAChange
              ? INFEASIBLE_PLAN_MESSAGE
              : savedClaudePlanIsReady
                ? ""
                : LOCAL_PLAN_MESSAGE,
          );
        }
        setPersistenceStatus("saved");
      } catch {
        if (cancelled) return;
        setPersistenceStatus("error");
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
    setClaudeState("idle");
    setClaudeExplanation(null);
    setClaudeMessage(
      proposal.feasibility === "infeasible"
        ? INFEASIBLE_PLAN_MESSAGE
        : LOCAL_PLAN_MESSAGE,
    );
    setClaudeQualityScore(null);
    setClaudeGenerationAttempts(null);
    setAlternativeReferenceBlocks([]);
    setProposalAttempt(0);
    setAiPlanRequested(false);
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
    if (!persistenceReady || !aiPlanRequested) return;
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
        setClaudeState("idle");
        setClaudeMessage(INFEASIBLE_PLAN_MESSAGE);
        setAiPlanRequested(false);
      });
      return () => {
        cancelled = true;
      };
    }
    requestAiPlanForWeek(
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
        setAiPlanRequested(false);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setPlan(fallback);
        setPlanSource("deterministic");
        setClaudeExplanation(null);
        setClaudeQualityScore(null);
        setClaudeGenerationAttempts(null);
        setClaudeMessage(aiPlanFailureMessage(error));
        setClaudeState("failed");
        setAiPlanRequested(false);
      });

    return () => {
      cancelled = true;
    };
  }, [aiPlanRequested, alternativeReferenceBlocks, fixedEvents, persistenceReady, proposalAttempt, scenario.availability, settings, tasks]);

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

  // The only place an AI plan request starts. When the plan on screen already
  // came from the AI, the request asks for one that differs from it.
  // The review of an AI plan stays in state while a different one is prepared,
  // so a snapshot saved meanwhile still describes the plan it holds.
  function requestAiPlan() {
    setClaudeState("loading");
    setClaudeMessage("");
    if (planSource === "claude") {
      setAlternativeReferenceBlocks(plan.blocks);
      setProposalAttempt((current) => current + 1);
    }
    setAiPlanRequested(true);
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
