import { useMemo, useState } from "react";
import {
  changePlan,
  decidedAfter,
  importMessage,
  withOffers,
  type ImportTarget,
  type Offer,
} from "@/lib/loadlens/calendar-import";
import { interruptionsOf } from "@/lib/loadlens/clashes";
import { isDemoWeek } from "@/lib/loadlens/fixtures";
import {
  newWeekAfter,
  savedWithNext,
  weekAhead,
  weekIsOver,
  type Handover,
  type WeekAhead,
} from "@/lib/loadlens/new-week";
import { comparePlans } from "@/lib/loadlens/plan-comparison";
import { weekOf } from "@/lib/loadlens/planner-week";
import {
  haveSameStart,
  planAsOf,
  planAt,
  restOfWeek,
  withBlockEnding,
  withBlocksBack,
} from "@/lib/loadlens/replan";
import { changeRoutine, isRoutineEvent, missedMeals, type RoutineExceptions } from "@/lib/loadlens/routines";
import { minutesOf } from "@/lib/loadlens/scheduling-helpers";
import { currentWeek, demoWeek, schedulingInputOf, type WeekContents } from "@/lib/loadlens/starting-week";
import { syllabusMessage, withSyllabus, type SyllabusOffer } from "@/lib/loadlens/syllabus";
import { browserTimeZone } from "@/lib/loadlens/zoned-time";
import {
  isWeeklyPlannerSnapshot,
  type PlannedWeek,
  type WeeklyPlannerSnapshot,
} from "@/lib/loadlens/persistence";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
  ScheduledTaskBlock,
  WorkRhythm,
} from "@/lib/loadlens/types";
import type { WeeklyCoachState } from "@/lib/loadlens/coach-context";
import type { WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import { usePlannerPersistence } from "../usePlannerPersistence";
import { BACK_TO_LOCAL_MESSAGE, notDoneMessage, PLANNED_AGAIN_MESSAGE } from "./plan-text";
import { useAiPlan, type PlanOrigin } from "./useAiPlan";
import { useNextSlot } from "./useNextSlot";
import { openGuide } from "./useSetupGuide";

function resetQuestion(hasNextWeek: boolean) {
  return `Delete your saved week${hasNextWeek ? " and the next one" : ""} and start again? This cannot be undone.`;
}

function currentWeekInBrowser() {
  return currentWeek(Date.now(), browserTimeZone());
}

function isEmptyWeek(
  { coreFixedEvents, drafts, routineExceptions, tasks }: Omit<WeekContents, "settings"> & Pick<WeeklyPlannerSnapshot, "drafts">,
) {
  return [tasks, drafts, coreFixedEvents, Object.keys(routineExceptions)].every((items) => items.length === 0);
}

/** A week and the plan that is on screen for it. */
type WeekWithPlan = WeekContents & PlanOrigin & { plan: Plan };

/** The last change, while one press can take it back. */
type Undo = {
  /** What the change did. */
  message: string;
  before: Pick<WeeklyPlannerSnapshot, "calendarDecisions" | "drafts"> & {
    /** Null when the change left the week and its plan alone. */
    week: WeekWithPlan | null;
  };
  /** The started work that it took out of the plan. */
  takenOut: ScheduledTaskBlock[];
};

/**
 * The Weekly Planner's week: its commitments, tasks and plan, and saving. Every
 * change replans with the local scheduler. `onReplan` runs before that, and
 * before another week is shown, so the caller can drop what then is stale.
 *
 * The week on screen is the current one, or the next while the student looks
 * ahead, and one snapshot holds both. Drafts wait for an estimate outside any
 * week, so the two share them.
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
  const [coreFixedEvents, setCoreFixedEvents] = useState(opening.coreFixedEvents);
  const [routineExceptions, setRoutineExceptions] = useState<RoutineExceptions>({});
  const [tasks, setTasks] = useState(opening.tasks);
  const [drafts, setDrafts] = useState(opening.drafts);
  const [calendarDecisions, setCalendarDecisions] = useState(opening.calendarDecisions);
  const [plan, setPlan] = useState(opening.plan);
  const input = useMemo(
    () => schedulingInputOf({ coreFixedEvents, routineExceptions, settings, tasks }),
    [coreFixedEvents, routineExceptions, settings, tasks],
  );
  const nextSlot = useNextSlot();
  const rest = useMemo(() => restOfWeek(input, plan, nextSlot), [input, nextSlot, plan]);
  const planStartAt = rest.input.settings.horizonStartAt;
  const planNow = useMemo(() => planAsOf(input, plan, nextSlot), [input, nextSlot, plan]);
  const [acceptedPlan, setAcceptedPlan] = useState<Plan | null>(null);
  const [wishes, setWishes] = useState("");
  const [handover, setHandover] = useState<Handover | null>(null);
  // Beside the current week: the next one, once the student has planned it.
  const [nextWeek, setNextWeek] = useState<PlannedWeek>();
  // While next week is on screen: the current one, and what the two began with.
  const [ahead, setAhead] = useState<WeekAhead | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const { localPlan, planSource, showPlanFrom, ...aiPlan } = useAiPlan({ input, onPlan: showPlan, plan, wishes });
  const comparison = useMemo(
    () => planSource === "claude" ? comparePlans(input, plan, localPlan) : null,
    [input, localPlan, plan, planSource],
  );

  /**
   * Shows another plan for the same week. Taking back a change of the week would
   * take this plan away too, so that is over. What left the plan alone can still
   * be taken back.
   */
  function showPlan(next: Plan) {
    setPlan(next);
    setUndo((last) => last?.before.week ? null : last);
  }

  /** Shows a week and a plan for it. What belonged to the one before it on screen ends. */
  function showPlanned(shown: WeekWithPlan) {
    onReplan();
    setUndo(null);
    setSettings(shown.settings);
    setCoreFixedEvents(shown.coreFixedEvents);
    setRoutineExceptions(shown.routineExceptions);
    setTasks(shown.tasks);
    setPlan(shown.plan);
    showPlanFrom(shown);
  }

  function showWeek(shown: PlannedWeek) {
    showPlanned(shown);
    setAcceptedPlan(shown.acceptedPlan);
    setWishes(shown.wishes ?? "");
  }

  function showCurrentWeek(saved: WeeklyPlannerSnapshot) {
    showWeek(saved);
    setDrafts(saved.drafts);
    setCalendarDecisions(saved.calendarDecisions);
    setNextWeek(saved.nextWeek);
    setAhead(null);
  }

  /**
   * Shows a saved week or, once that is over, the week that follows it. The
   * Course Planner has no place to say what stayed behind, so a student who
   * comes back to that one finds the ended week waiting here.
   */
  function openWeek(saved: WeeklyPlannerSnapshot) {
    const now = Date.now();
    const next = isShown && weekIsOver(saved.settings, now) ? newWeekAfter(saved, now) : null;
    showCurrentWeek(next?.week ?? saved);
    setHandover(next?.handover ?? null);
  }

  const shown = useMemo<PlannedWeek>(() => ({
    settings,
    coreFixedEvents,
    routineExceptions,
    tasks,
    plan,
    acceptedPlan,
    planSource,
    localPlan,
    wishes: wishes.trim() ? wishes : undefined,
  }), [acceptedPlan, coreFixedEvents, localPlan, plan, planSource, routineExceptions, settings, tasks, wishes]);
  const savedSnapshot = useMemo(
    () => ahead
      ? savedWithNext(ahead, shown, { calendarDecisions, drafts })
      : { ...shown, drafts, nextWeek, calendarDecisions },
    [ahead, calendarDecisions, drafts, nextWeek, shown],
  );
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
  const hasNextWeek = savedSnapshot.nextWeek !== undefined;
  const hasOwnWork = !isDemo && (hasNextWeek || !isEmptyWeek(savedSnapshot));
  const isCurrentWeekOver = weekIsOver(savedSnapshot.settings, nextSlot);
  // A draft that is due before next week can only be done in the current one.
  const shownDrafts = ahead
    ? drafts.filter(({ deadlineAt }) => !deadlineAt || Date.parse(deadlineAt) > Date.parse(horizonStartAt))
    : drafts;

  /** Shows next week, which begins with what the current one leaves for it. */
  function showNextWeek() {
    if (ahead) return;
    const found = weekAhead(savedSnapshot);
    showWeek(found.next);
    setAhead(found);
  }

  function showThisWeek() {
    if (ahead) showCurrentWeek(savedSnapshot);
  }

  /** Shows the demo week in place of an empty week. */
  function loadDemoWeek() {
    if (!hasOwnWork) openWeek(demoWeek());
  }

  /** Goes on from a week that ended while the page stayed open. */
  function startNewWeek() {
    openWeek(savedSnapshot);
  }

  function resetWeeklyPlanner() {
    const mayHoldMore = !persistenceReady || persistenceStatus === "load-failed";
    if ((hasOwnWork || mayHoldMore) && !window.confirm(resetQuestion(hasNextWeek))) return;
    openGuide.keep(null);
    resetSavedPlanner();
  }

  /**
   * Changes the week and replans it from now on. The change is stored only
   * once there is a plan for it, so a week that cannot be planned is never
   * saved. What has started stays as in `followed`, the plan on screen.
   */
  function replan(change: Partial<WeekContents>, followed = plan) {
    const next = { coreFixedEvents, routineExceptions, settings, tasks, ...change };
    showPlanned({
      ...next,
      plan: planAt(schedulingInputOf(next), followed, Date.now()),
      localPlan: undefined,
      planSource: "deterministic",
    });
  }

  /**
   * For work that has started and was not done from `endAt` on, which can be its
   * start. Those minutes are planned again.
   */
  function endBlockAt(block: ScheduledTaskBlock, endAt: string) {
    const task = tasks.find(({ id }) => id === block.taskId);
    if (!task) return;
    replan({}, withBlockEnding(plan, block, endAt));
    setUndo({
      message: notDoneMessage(task.title, minutesOf([{ startAt: endAt, endAt: block.endAt }])),
      before: { calendarDecisions, drafts, week: shown },
      takenOut: [block],
    });
  }

  /**
   * Takes the last change back. The plan from before it returns as it was, unless
   * other work has started since. Then the scheduler plans the rest again.
   */
  function undoLastChange() {
    if (!undo) return;
    const { before, takenOut } = undo;
    setUndo(null);
    setDrafts(before.drafts);
    setCalendarDecisions(before.calendarDecisions);
    if (!before.week) return;
    const now = Date.now();
    const followed = withBlocksBack(input, plan, takenOut, now);
    if (haveSameStart(schedulingInputOf(before.week), followed, before.week.plan, now)) showPlanned(before.week);
    else replan(before.week, followed);
  }

  /**
   * Puts the local plan back that the AI plan took the place of. Once other
   * work has started in the AI plan, the scheduler plans the rest again.
   */
  function returnToLocalPlan() {
    if (localPlan && haveSameStart(input, plan, localPlan, Date.now())) {
      onReplan();
      showPlan(localPlan);
      showPlanFrom({ planSource: "deterministic" }, BACK_TO_LOCAL_MESSAGE);
    } else {
      replan({});
      // A week from before LoadLens kept the local plan has none, so nothing can be said of it.
      showPlanFrom({ planSource: "deterministic" }, localPlan ? PLANNED_AGAIN_MESSAGE : BACK_TO_LOCAL_MESSAGE);
    }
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

  /**
   * Adds what the student took from a calendar. Deadlines wait for an estimate,
   * outside the plan. Canvas is read again another day, so what the student
   * has decided about its items is kept.
   */
  function addFromCalendar(offers: Offer[], isCanvas: boolean) {
    const { drafts: nextDrafts, ...planned } = withOffers(
      { coreFixedEvents, drafts, tasks }, offers, settings, Date.now(),
    );
    const changesPlan = changePlan(offers);
    if (changesPlan) replan(planned);
    setDrafts(nextDrafts);
    if (isCanvas) setCalendarDecisions(decidedAfter(calendarDecisions ?? [], offers, Date.now()));
    setUndo(offers.some(({ isTaken }) => isTaken) ? {
      message: importMessage(offers),
      before: { calendarDecisions, drafts, week: changesPlan ? shown : null },
      takenOut: [],
    } : null);
  }

  /** Adds the deadlines that the student took from a syllabus, for the whole term. */
  function addFromSyllabus(offers: SyllabusOffer[]) {
    setDrafts(withSyllabus({ coreFixedEvents, drafts, tasks }, offers, Date.now()));
    setUndo({
      message: syllabusMessage(offers),
      before: { calendarDecisions, drafts, week: null },
      takenOut: [],
    });
  }

  function removeDraft(id: string) {
    setDrafts((current) => current.filter((draft) => draft.id !== id));
    setUndo(null);
  }

  function acceptPlan() {
    setAcceptedPlan({ ...plan, status: "accepted" });
  }

  function currentWeeklyCoachState(): WeeklyCoachState {
    return { ...input, plan };
  }

  // The week that is saved beside the one on screen, if there is one.
  const otherWeek = ahead?.current ?? nextWeek;
  const importTarget: ImportTarget = {
    current: { coreFixedEvents, drafts, tasks },
    decisions: calendarDecisions ?? [],
    otherWeek,
    settings,
  };

  return {
    acceptedPlan,
    acceptPlan,
    addEvents,
    addFromCalendar,
    addFromSyllabus,
    addTask,
    /** The student's wishes, asking for an AI plan and, while one is on screen, what it changes. */
    aiPlan: { ...aiPlan, changeWishes: setWishes, comparison, returnToLocalPlan, wishes },
    availability: input.availability,
    changeWorkRhythm,
    commitWeeklyCoachAction,
    confirmDraft,
    currentWeeklyCoachState,
    deleteEvent,
    deleteTask,
    drafts: shownDrafts,
    dropUndo: () => setUndo(null),
    endBlockAt,
    fixedEvents: input.fixedEvents,
    handover,
    hasNextWeek,
    hasOwnWork,
    hasStartedWork: rest.started.length > 0,
    hasWorkLeft: rest.input.tasks.length > 0,
    hideHandover: () => setHandover(null),
    importTarget,
    interruptions: interruptionsOf(rest.started, input.fixedEvents, nextSlot),
    isCurrentWeekOver,
    isDemo,
    isEmpty: isEmptyWeek({ coreFixedEvents, drafts: shownDrafts, routineExceptions, tasks }),
    isNextWeek: ahead !== null,
    isOver: weekIsOver(settings, nextSlot),
    /** Shows what a student's file holds in place of all that is saved. */
    loadCopy: openWeek,
    loadDemoWeek,
    nextSlot,
    otherWeek,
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
    showNextWeek,
    showThisWeek,
    /** A block has started when its start is before this. In the demo week, whose dates are set, none does. */
    startedBefore: isDemo ? -Infinity : nextSlot,
    startNewWeek,
    tasks,
    undo,
    undoLastChange,
    week,
  };
}

export type WeeklyPlannerState = ReturnType<typeof useWeeklyPlanner>;
