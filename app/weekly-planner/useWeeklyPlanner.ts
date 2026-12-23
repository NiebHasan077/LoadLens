import { useEffect, useMemo, useState } from "react";
import type { ClaudeScheduleNarrative } from "@/lib/loadlens/claude-schedule";
import { isDemoWeek } from "@/lib/loadlens/fixtures";
import { studyHours, weekOf } from "@/lib/loadlens/planner-week";
import { planRest, restOfWeek, withStarted } from "@/lib/loadlens/replan";
import {
  isRoutineEvent,
  withRoutines,
  type RoutineExceptions,
} from "@/lib/loadlens/routines";
import { currentWeek, demoWeek } from "@/lib/loadlens/starting-week";
import { knownTimeZone } from "@/lib/loadlens/zoned-time";
import {
  isWeeklyPlannerSnapshot,
  type WeeklyPlannerSnapshot,
} from "@/lib/loadlens/persistence";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
  WorkRhythm,
} from "@/lib/loadlens/types";
import type { WeeklyCoachState } from "@/lib/loadlens/coach-context";
import type { WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import { aiPlanFailureMessage } from "@/lib/loadlens/ai-plan-request";
import { usePlannerPersistence } from "../usePlannerPersistence";
import type { AiPlanState } from "./ClaudeScheduleCard";
import { requestAiPlanForWeek } from "./request-ai-plan";
import { useNextSlot } from "./useNextSlot";

const LOCAL_PLAN_MESSAGE =
  "The local scheduler built this plan. It works without AI and validates every placement. Choose Plan with AI for an AI-generated schedule.";
const REST_PLAN_MESSAGE =
  `${LOCAL_PLAN_MESSAGE} Work that has started stays where it was and counts as done; only the rest was planned again.`;
const INFEASIBLE_PLAN_MESSAGE =
  "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.";
const NOTHING_TO_PLAN_MESSAGE =
  "No work is left that still fits this week, so there is nothing for AI to plan.";

const RESET_QUESTION =
  "Delete your saved week and start again? This cannot be undone.";

function currentWeekInBrowser() {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  return currentWeek(Date.now(), knownTimeZone(timeZone));
}

/**
 * The Weekly Planner's week: its commitments, tasks and plan, the AI plan
 * request, and saving. Every change replans with the local scheduler, and
 * `onReplan` runs first, so the caller can drop what a new plan makes stale.
 *
 * Until `ready` the week is not known: a saved one may still arrive, and the
 * server, which renders the page first, knows neither the student's date nor
 * their time zone. Show no week before then.
 */
export function useWeeklyPlanner({ onReplan }: { onReplan: () => void }) {
  const [opening] = useState(currentWeekInBrowser);
  const [settings, setSettings] = useState(opening.settings);
  const { horizonStartAt, timezone } = settings;
  const week = useMemo(() => weekOf({ horizonStartAt, timezone }), [horizonStartAt, timezone]);
  const availability = useMemo(() => studyHours(week), [week]);
  const [coreFixedEvents, setCoreFixedEvents] = useState(opening.coreFixedEvents);
  const [routineExceptions, setRoutineExceptions] = useState<RoutineExceptions>({});
  const fixedEvents = useMemo(
    () => withRoutines(coreFixedEvents, routineExceptions, week),
    [coreFixedEvents, routineExceptions, week],
  );
  const [tasks, setTasks] = useState(opening.tasks);
  const [drafts, setDrafts] = useState(opening.drafts);
  const [plan, setPlan] = useState(opening.plan);
  const nextSlot = useNextSlot();
  const rest = useMemo(
    () => restOfWeek({ fixedEvents, tasks, availability, settings }, plan, nextSlot),
    [availability, fixedEvents, nextSlot, plan, settings, tasks],
  );
  const [acceptedPlan, setAcceptedPlan] = useState<Plan | null>(null);
  const [claudeState, setClaudeState] = useState<AiPlanState>("idle");
  const [claudeExplanation, setClaudeExplanation] = useState<ClaudeScheduleNarrative | null>(null);
  const [claudeMessage, setClaudeMessage] = useState(LOCAL_PLAN_MESSAGE);
  const [claudeQualityScore, setClaudeQualityScore] = useState<number | null>(null);
  const [claudeGenerationAttempts, setClaudeGenerationAttempts] = useState<number | null>(null);
  const [alternativeReferenceBlocks, setAlternativeReferenceBlocks] = useState<Plan["blocks"]>([]);
  const [planSource, setPlanSource] = useState<"deterministic" | "claude">("deterministic");
  const [workspaceView, setWorkspaceView] = useState<"week" | "courses">("week");
  const [proposalAttempt, setProposalAttempt] = useState(0);
  const [aiPlanRequested, setAiPlanRequested] = useState(false);

  function showWeek(saved: WeeklyPlannerSnapshot) {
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

  const savedSnapshot = useMemo<WeeklyPlannerSnapshot>(() => ({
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
  }), [acceptedPlan, claudeExplanation, claudeGenerationAttempts, claudeQualityScore, coreFixedEvents, drafts, plan, planSource, routineExceptions, settings, tasks, workspaceView]);
  const {
    ready: persistenceReady,
    reset: resetSavedPlanner,
    status: persistenceStatus,
  } = usePlannerPersistence({
    isSnapshot: isWeeklyPlannerSnapshot,
    restore: showWeek,
    scope: "weekly",
    snapshot: savedSnapshot,
  });

  const isDemo = isDemoWeek(settings);
  const isEmpty = tasks.length === 0 && drafts.length === 0 && coreFixedEvents.length === 0;

  /** Shows the demo week in place of an empty week. */
  function loadDemoWeek() {
    if (!isEmpty) return;
    onReplan();
    showWeek(demoWeek());
  }

  function resetWeeklyPlanner() {
    const nothingToLose =
      persistenceReady && persistenceStatus !== "load-failed" && (isDemo || isEmpty);
    if (nothingToLose || window.confirm(RESET_QUESTION)) resetSavedPlanner();
  }

  /** Replans from now on. What has started stays as in `followed`, the plan on screen. */
  function replan(
    nextTasks = tasks,
    nextEvents = fixedEvents,
    nextSettings = settings,
    followed = plan,
  ) {
    onReplan();
    const nextRest = restOfWeek({
      fixedEvents: nextEvents,
      tasks: nextTasks,
      availability,
      settings: nextSettings,
    }, followed, Date.now());
    const proposal = planRest(nextRest);
    setPlan(proposal);
    setPlanSource("deterministic");
    setClaudeState("idle");
    setClaudeExplanation(null);
    setClaudeMessage(
      proposal.feasibility === "infeasible"
        ? INFEASIBLE_PLAN_MESSAGE
        : nextRest.started.length > 0
          ? REST_PLAN_MESSAGE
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
      replan(nextState.tasks, fixedEvents, settings, nextState.plan);
      return;
    }

    let nextEvents: FixedEvent[];
    if (action.targetId.startsWith("routine-")) {
      const nextExceptions: RoutineExceptions = {
        ...routineExceptions,
        [action.targetId]: action.after,
      };
      setRoutineExceptions(nextExceptions);
      nextEvents = withRoutines(coreFixedEvents, nextExceptions, week);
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
      nextEvents = withRoutines(nextCoreEvents, routineExceptions, week);
    }
    replan(tasks, nextEvents);
  }

  function changeWorkRhythm(workRhythm: WorkRhythm) {
    const nextSettings = { ...settings, workRhythm };
    setSettings(nextSettings);
    replan(tasks, fixedEvents, nextSettings);
  }

  useEffect(() => {
    if (!persistenceReady || !aiPlanRequested) return;
    let cancelled = false;
    // The AI plans only what has not started, and its plan keeps the rest.
    const toPlan = restOfWeek({ fixedEvents, tasks, availability, settings }, plan, Date.now());
    const fallback = planRest(toPlan);
    const isInfeasible = fallback.feasibility === "infeasible";
    if (isInfeasible || fallback.blocks.length === toPlan.started.length) {
      Promise.resolve().then(() => {
        if (cancelled) return;
        setPlan(fallback);
        setPlanSource("deterministic");
        setClaudeExplanation(null);
        setClaudeQualityScore(null);
        setClaudeGenerationAttempts(null);
        setClaudeState("idle");
        setClaudeMessage(isInfeasible ? INFEASIBLE_PLAN_MESSAGE : NOTHING_TO_PLAN_MESSAGE);
        setAiPlanRequested(false);
      });
      return () => {
        cancelled = true;
      };
    }
    const firstStart = Date.parse(toPlan.input.settings.horizonStartAt);
    requestAiPlanForWeek(
      toPlan.input,
      fallback.inputFingerprint,
      proposalAttempt,
      alternativeReferenceBlocks.filter((block) => Date.parse(block.startAt) >= firstStart),
    )
      .then((result) => {
        if (cancelled) return;
        setPlan(withStarted(toPlan, result.plan));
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
  }, [aiPlanRequested, alternativeReferenceBlocks, availability, fixedEvents, persistenceReady, plan, proposalAttempt, settings, tasks]);

  function confirmDraft(task: FlexibleTask) {
    const nextTasks = [...tasks, task];
    setTasks(nextTasks);
    setDrafts((current) => current.filter((draft) => draft.id !== task.id));
    replan(nextTasks, fixedEvents);
  }

  function addTask(task: FlexibleTask) {
    const nextTasks = [...tasks, task];
    setTasks(nextTasks);
    replan(nextTasks, fixedEvents);
  }

  function saveEvent(updated: FixedEvent) {
    let nextEvents: FixedEvent[];
    if (isRoutineEvent(updated)) {
      const nextExceptions = { ...routineExceptions, [updated.id]: updated };
      setRoutineExceptions(nextExceptions);
      nextEvents = withRoutines(coreFixedEvents, nextExceptions, week);
    } else {
      const nextCoreEvents = coreFixedEvents.map((event) =>
        event.id === updated.id ? updated : event,
      );
      setCoreFixedEvents(nextCoreEvents);
      nextEvents = withRoutines(nextCoreEvents, routineExceptions, week);
    }
    replan(tasks, nextEvents);
  }

  function saveTask(updated: FlexibleTask) {
    const nextTasks = tasks.map((task) => task.id === updated.id ? updated : task);
    setTasks(nextTasks);
    replan(nextTasks, fixedEvents);
  }

  /** Deletes a task the student entered. Any other task stays, and the result is false. */
  function deleteTask(id: string) {
    const task = tasks.find((candidate) => candidate.id === id);
    if (!task || task.source.kind !== "manual") return false;

    const nextTasks = tasks.filter((candidate) => candidate.id !== id);
    setTasks(nextTasks);
    replan(nextTasks, fixedEvents);
    return true;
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

  function acceptPlan() {
    setAcceptedPlan({ ...plan, status: "accepted" });
  }

  function currentWeeklyCoachState(): WeeklyCoachState {
    return {
      fixedEvents,
      tasks,
      availability,
      settings,
      plan,
    };
  }

  return {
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
    hasWorkLeft: rest.input.tasks.length > 0,
    isDemo,
    isEmpty,
    loadDemoWeek,
    persistenceStatus,
    plan,
    planSource,
    planStartAt: rest.input.settings.horizonStartAt,
    ready: persistenceReady,
    requestAiPlan,
    resetWeeklyPlanner,
    saveEvent,
    saveTask,
    setWorkspaceView,
    settings,
    tasks,
    week,
    workspaceView,
  };
}
