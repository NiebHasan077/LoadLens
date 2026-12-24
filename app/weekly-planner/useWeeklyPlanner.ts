import { useMemo, useState } from "react";
import { changePlan, withOffers, type Offer } from "@/lib/loadlens/calendar-import";
import { isDemoWeek } from "@/lib/loadlens/fixtures";
import { newWeekAfter, weekIsOver, type Handover } from "@/lib/loadlens/new-week";
import { studyHours, weekOf } from "@/lib/loadlens/planner-week";
import { planAsOf, planRest, restOfWeek } from "@/lib/loadlens/replan";
import {
  changeRoutine,
  isRoutineEvent,
  missedMeals,
  withRoutines,
  type RoutineExceptions,
} from "@/lib/loadlens/routines";
import { currentWeek, demoWeek } from "@/lib/loadlens/starting-week";
import { browserTimeZone } from "@/lib/loadlens/zoned-time";
import { isWeeklyPlannerSnapshot, type WeeklyPlannerSnapshot } from "@/lib/loadlens/persistence";
import type { FixedEvent, FlexibleTask, Plan, WorkRhythm } from "@/lib/loadlens/types";
import type { WeeklyCoachState } from "@/lib/loadlens/coach-context";
import type { WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import { usePlannerPersistence } from "../usePlannerPersistence";
import { infeasiblePlanMessage, LOCAL_PLAN_MESSAGE, REST_PLAN_MESSAGE } from "./plan-text";
import { useAiPlan } from "./useAiPlan";
import { forgetDecisions } from "./useCanvasCalendar";
import { useNextSlot } from "./useNextSlot";

const RESET_QUESTION =
  "Delete your saved week and start again? This cannot be undone.";

/** What a student or the Coach can change in a week, each change with a new plan. */
type WeekContents = Pick<
  WeeklyPlannerSnapshot,
  "coreFixedEvents" | "routineExceptions" | "settings" | "tasks"
>;

function currentWeekInBrowser() {
  return currentWeek(Date.now(), browserTimeZone());
}

/**
 * The Weekly Planner's week: its commitments, tasks and plan, and saving. Every
 * change replans with the local scheduler, and `onReplan` runs first, so the
 * caller can drop what a new plan makes stale.
 *
 * Until `ready` the week is not known: a saved one may still arrive, and the
 * server, which renders the page first, knows neither the student's date nor
 * their time zone. Show no week before then. `isShown` is false while the
 * Course Planner is on screen instead.
 */
export function useWeeklyPlanner({ isShown, onReplan }: { isShown: boolean; onReplan: () => void }) {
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
  const input = useMemo(
    () => ({ fixedEvents, tasks, availability, settings }),
    [availability, fixedEvents, settings, tasks],
  );
  const nextSlot = useNextSlot();
  const rest = useMemo(() => restOfWeek(input, plan, nextSlot), [input, nextSlot, plan]);
  const planStartAt = rest.input.settings.horizonStartAt;
  const planNow = useMemo(() => planAsOf(input, plan, nextSlot), [input, nextSlot, plan]);
  const [acceptedPlan, setAcceptedPlan] = useState<Plan | null>(null);
  const [handover, setHandover] = useState<Handover | null>(null);
  const aiPlan = useAiPlan({ input, onPlan: setPlan, plan });

  function showWeek(saved: WeeklyPlannerSnapshot) {
    setSettings(saved.settings);
    setCoreFixedEvents(saved.coreFixedEvents);
    setRoutineExceptions(saved.routineExceptions);
    setTasks(saved.tasks);
    setDrafts(saved.drafts);
    setPlan(saved.plan);
    setAcceptedPlan(saved.acceptedPlan);
    aiPlan.showSavedPlan(saved);
  }

  /**
   * Shows a saved week or, once that is over, the week that follows it. The
   * Course Planner has no place to say what stayed behind, so a student who
   * comes back to that one finds the ended week waiting here.
   */
  function openWeek(saved: WeeklyPlannerSnapshot) {
    const now = Date.now();
    const next = isShown && weekIsOver(saved.settings, now) ? newWeekAfter(saved, now) : null;
    showWeek(next?.week ?? saved);
    setHandover(next?.handover ?? null);
  }

  const savedSnapshot = useMemo<WeeklyPlannerSnapshot>(() => ({
    settings,
    coreFixedEvents,
    routineExceptions,
    tasks,
    drafts,
    plan,
    acceptedPlan,
    ...aiPlan.review,
  }), [acceptedPlan, aiPlan.review, coreFixedEvents, drafts, plan, routineExceptions, settings, tasks]);
  const {
    ready: persistenceReady,
    reset: resetSavedPlanner,
    status: persistenceStatus,
  } = usePlannerPersistence({
    isSnapshot: isWeeklyPlannerSnapshot,
    restore: openWeek,
    scope: "weekly",
    snapshot: savedSnapshot,
  });

  const isDemo = isDemoWeek(settings);
  const isEmpty = [tasks, drafts, coreFixedEvents, Object.keys(routineExceptions)]
    .every((items) => items.length === 0);
  const hasOwnWork = !isDemo && !isEmpty;

  /** Shows the demo week in place of an empty week. */
  function loadDemoWeek() {
    if (!isEmpty) return;
    onReplan();
    openWeek(demoWeek());
  }

  /** Shows the week from a student's file in place of the one on screen. */
  function loadCopy(saved: WeeklyPlannerSnapshot) {
    onReplan();
    forgetDecisions();
    openWeek(saved);
  }

  /** Goes on from a week that ended while the page stayed open. */
  function startNewWeek() {
    onReplan();
    openWeek(savedSnapshot);
  }

  function resetWeeklyPlanner() {
    const mayHoldMore = !persistenceReady || persistenceStatus === "load-failed";
    if ((hasOwnWork || mayHoldMore) && !window.confirm(RESET_QUESTION)) return;
    forgetDecisions();
    resetSavedPlanner();
  }

  /**
   * Changes the week and replans it from now on. The change is stored only
   * once there is a plan for it, so a week that cannot be planned is never
   * saved. What has started stays as in `followed`, the plan on screen.
   */
  function replan(change: Partial<WeekContents>, followed = plan) {
    const next = { coreFixedEvents, routineExceptions, settings, tasks, ...change };
    const nextRest = restOfWeek(
      {
        availability,
        fixedEvents: withRoutines(next.coreFixedEvents, next.routineExceptions, week),
        settings: next.settings,
        tasks: next.tasks,
      },
      followed,
      Date.now(),
    );
    const nextPlan = planRest(nextRest);
    onReplan();
    setCoreFixedEvents(next.coreFixedEvents);
    setRoutineExceptions(next.routineExceptions);
    setSettings(next.settings);
    setTasks(next.tasks);
    setPlan(nextPlan);
    aiPlan.showLocalPlan(nextRest.started.length > 0 ? REST_PLAN_MESSAGE : LOCAL_PLAN_MESSAGE);
  }

  function commitWeeklyCoachAction(
    nextState: WeeklyCoachState,
    action: WeeklyCoachAction,
  ) {
    if (action.itemKind === "flexible-task") {
      replan({ tasks: nextState.tasks }, nextState.plan);
    } else if (action.after) {
      saveEvent(action.after);
    } else {
      deleteEvent(action.targetId);
    }
  }

  function changeWorkRhythm(workRhythm: WorkRhythm) {
    replan({ settings: { ...settings, workRhythm } });
  }

  function confirmDraft(task: FlexibleTask) {
    replan({ tasks: [...tasks, task] });
    removeDraft(task.id);
  }

  function addTask(task: FlexibleTask) {
    replan({ tasks: [...tasks, task] });
  }

  function addEvents(added: FixedEvent[]) {
    replan({ coreFixedEvents: [...coreFixedEvents, ...added] });
  }

  /** Changes the event with this id, or adds it to the week. */
  function saveEvent(saved: FixedEvent) {
    if (isRoutineEvent(saved)) {
      replan({ routineExceptions: changeRoutine(routineExceptions, saved, coreFixedEvents, week) });
      return;
    }
    const isKnown = coreFixedEvents.some((event) => event.id === saved.id);
    replan({
      coreFixedEvents: isKnown
        ? coreFixedEvents.map((event) => event.id === saved.id ? saved : event)
        : [...coreFixedEvents, saved],
    });
  }

  function deleteEvent(id: string) {
    replan(isRoutineEvent({ id })
      ? { routineExceptions: { ...routineExceptions, [id]: null } }
      : { coreFixedEvents: coreFixedEvents.filter((event) => event.id !== id) });
  }

  function saveTask(updated: FlexibleTask) {
    replan({ tasks: tasks.map((task) => task.id === updated.id ? updated : task) });
  }

  function deleteTask(id: string) {
    replan({ tasks: tasks.filter((task) => task.id !== id) });
  }

  /** Adds what the student took from a calendar. Deadlines wait for an estimate, outside the plan. */
  function addFromCalendar(offers: Offer[]) {
    const { drafts: nextDrafts, ...planned } = withOffers(
      { coreFixedEvents, drafts, tasks }, offers, settings, Date.now(),
    );
    if (changePlan(offers)) replan(planned);
    setDrafts(nextDrafts);
  }

  function removeDraft(id: string) {
    setDrafts((current) => current.filter((draft) => draft.id !== id));
  }

  function acceptPlan() {
    setAcceptedPlan({ ...plan, status: "accepted" });
  }

  function currentWeeklyCoachState(): WeeklyCoachState {
    return { ...input, plan };
  }

  return {
    acceptedPlan,
    acceptPlan,
    addEvents,
    addFromCalendar,
    addTask,
    aiPlan: {
      ...aiPlan.review,
      message: planNow.feasibility === "infeasible" ? infeasiblePlanMessage(planNow) : aiPlan.message,
      request: aiPlan.request,
      state: aiPlan.state,
    },
    availability,
    changeWorkRhythm,
    commitWeeklyCoachAction,
    confirmDraft,
    coreFixedEvents,
    currentWeeklyCoachState,
    deleteEvent,
    deleteTask,
    drafts,
    fixedEvents,
    handover,
    hasOwnWork,
    hasWorkLeft: rest.input.tasks.length > 0,
    hideHandover: () => setHandover(null),
    isDemo,
    isEmpty,
    isOver: weekIsOver(settings, nextSlot),
    loadCopy,
    loadDemoWeek,
    nextSlot,
    persistenceStatus,
    plan,
    planNow,
    mealsMissed: missedMeals(coreFixedEvents, routineExceptions, week, Date.parse(planStartAt)),
    planStartAt,
    ready: persistenceReady,
    removeDraft,
    resetWeeklyPlanner,
    savedSnapshot,
    saveEvent,
    saveTask,
    settings,
    startNewWeek,
    tasks,
    week,
  };
}

export type WeeklyPlannerState = ReturnType<typeof useWeeklyPlanner>;
