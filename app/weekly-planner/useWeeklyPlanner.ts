import { useMemo, useState } from "react";
import { decidedAfter } from "@/lib/loadlens/calendar-decisions";
import {
  changePlan,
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
  withSameRepeats,
  withWorkBack,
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
import { waitingDeadlines } from "@/lib/loadlens/later-work";
import { missedMeals, type RoutineExceptions } from "@/lib/loadlens/routines";
import { minutesOf } from "@/lib/loadlens/scheduling-helpers";
import { currentWeek, demoWeek, schedulingInputOf, type WeekContents } from "@/lib/loadlens/starting-week";
import { syllabusMessage, withSyllabus, type SyllabusOffer } from "@/lib/loadlens/syllabus";
import {
  asCancelled,
  eventsWithCancelled,
  withCancelled,
  withEvent,
  withoutEvent,
  withPutBack,
} from "@/lib/loadlens/week-events";
import { browserTimeZone } from "@/lib/loadlens/zoned-time";
import {
  isWeeklyPlannerSnapshot,
  type Handover,
  type PlannedWeek,
  type WeeklyPlannerSnapshot,
} from "@/lib/loadlens/persistence";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  Plan,
  ScheduledTaskBlock,
  WorkRhythm,
} from "@/lib/loadlens/types";
import type { WeeklyCoachState } from "@/lib/loadlens/coach-context";
import { deadlineOf, isCancellation, type WeeklyCoachAction } from "@/lib/loadlens/coach-actions";
import { usePlannerPersistence } from "../usePlannerPersistence";
import {
  BACK_TO_LOCAL_MESSAGE,
  cancelledMessage,
  importedNextWeekMessage,
  nextWeekMessage,
  notDoneMessage,
  PLANNED_AGAIN_MESSAGE,
} from "./plan-text";
import { useAiPlan, type PlanOrigin } from "./useAiPlan";
import { useNextSlot } from "./useNextSlot";
import { openGuide } from "./useSetupGuide";

function resetQuestion(hasNextWeek: boolean) {
  return `Delete your saved week${hasNextWeek ? " and the next one" : ""} and start again? This cannot be undone.`;
}

function currentWeekInBrowser() {
  return currentWeek(Date.now(), browserTimeZone());
}

function isEmptyWeek(week: Omit<WeekContents, "settings"> & Pick<WeeklyPlannerSnapshot, "drafts">) {
  return [week.tasks, week.drafts, eventsWithCancelled(week), Object.keys(week.routineExceptions)]
    .every((items) => items.length === 0);
}

/** A week and the plan that is on screen for it. */
type WeekWithPlan = WeekContents & PlanOrigin & { plan: Plan };

/** The last change, while one press can take it back. */
type Undo = {
  /** What the change did. */
  message: string;
  before: Pick<WeeklyPlannerSnapshot, "calendarDecisions" | "drafts" | "handover" | "nextWeek"> & {
    /** Null when taking it back leaves the week on screen and its plan alone. */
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
  const [cancelled, setCancelled] = useState<FixedEvent[]>([]);
  const [routineExceptions, setRoutineExceptions] = useState<RoutineExceptions>({});
  const [tasks, setTasks] = useState(opening.tasks);
  const [drafts, setDrafts] = useState(opening.drafts);
  const [calendarDecisions, setCalendarDecisions] = useState(opening.calendarDecisions);
  const [plan, setPlan] = useState(opening.plan);
  const contents = useMemo<WeekContents>(
    () => ({ cancelled, coreFixedEvents, routineExceptions, settings, tasks }),
    [cancelled, coreFixedEvents, routineExceptions, settings, tasks],
  );
  const input = useMemo(() => schedulingInputOf(contents), [contents]);
  const nextSlot = useNextSlot();
  const rest = useMemo(() => restOfWeek(input, plan, nextSlot), [input, nextSlot, plan]);
  const planStartAt = rest.input.settings.horizonStartAt;
  const planNow = useMemo(() => planAsOf(input, plan, nextSlot), [input, nextSlot, plan]);
  const [acceptedPlan, setAcceptedPlan] = useState<Plan | null>(null);
  const [wishes, setWishes] = useState("");
  // How the current week took the place of the one before it, until the student has read that.
  const [handover, setHandover] = useState<Handover>();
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
   * take this plan away too, so that is over. What leaves the plan alone can still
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
    setCancelled(shown.cancelled ?? []);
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
    setHandover(saved.handover);
    setAhead(null);
  }

  /**
   * Shows a saved week or, once that is over, the week that follows it. The
   * Course Planner has no place to say what stayed behind, so a student who
   * comes back to that one finds the ended week waiting here.
   */
  function openWeek(saved: WeeklyPlannerSnapshot) {
    const now = Date.now();
    if (isShown && weekIsOver(saved.settings, now)) {
      const { handover: begun, week: next } = newWeekAfter(saved, now);
      showCurrentWeek({ ...next, handover: begun });
    } else {
      showCurrentWeek(saved);
    }
  }

  const shown = useMemo<PlannedWeek>(() => ({
    settings,
    coreFixedEvents,
    cancelled: cancelled.length > 0 ? cancelled : undefined,
    routineExceptions,
    tasks,
    plan,
    acceptedPlan,
    planSource,
    localPlan,
    wishes: wishes.trim() ? wishes : undefined,
  }), [acceptedPlan, cancelled, coreFixedEvents, localPlan, plan, planSource, routineExceptions, settings, tasks, wishes]);
  const savedSnapshot = useMemo(
    () => ahead
      ? savedWithNext(ahead, shown, { calendarDecisions, drafts })
      : { ...shown, drafts, nextWeek, handover, calendarDecisions },
    [ahead, calendarDecisions, drafts, handover, nextWeek, shown],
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
    const next = { ...contents, ...change };
    showPlanned({
      ...next,
      plan: planAt(schedulingInputOf(next), followed, Date.now()),
      localPlan: undefined,
      planSource: "deterministic",
    });
  }

  /** The planned next week with the classes and work shifts that a change brings into the current one or takes out of it, if there are any. */
  function nextWeekWith(change: Partial<WeekContents>) {
    return nextWeek && !ahead
      ? withSameRepeats(nextWeek, { after: { ...contents, ...change }, before: contents }, Date.now())
      : null;
  }

  /**
   * Replans the week with another event in it, a changed one, or one less. A class
   * or work shift that comes into the current week that way goes into a next week
   * that is planned already too, and one that the student deletes leaves both. They
   * can take that back for next week alone.
   */
  function replanWithEvents(change: Partial<WeekContents>, followed = plan) {
    const repeated = nextWeekWith(change);
    replan(change, followed);
    if (!repeated) return;
    setNextWeek(repeated.week);
    offerUndo(nextWeekMessage(repeated), null);
  }

  /** Says what the last change did, and offers to put the planner back as it is in this render, before that change. */
  function offerUndo(message: string, week: WeekWithPlan | null, takenOut: ScheduledTaskBlock[] = []) {
    setUndo({ message, before: { calendarDecisions, drafts, handover, nextWeek, week }, takenOut });
  }

  /**
   * For work that has started and was not done from `endAt` on, which can be its
   * start. Those minutes are planned again.
   */
  function endBlockAt(block: ScheduledTaskBlock, endAt: string) {
    const task = tasks.find(({ id }) => id === block.taskId);
    if (!task) return;
    replan({}, withBlockEnding(plan, block, endAt));
    offerUndo(notDoneMessage(task.title, minutesOf([{ startAt: endAt, endAt: block.endAt }])), shown, [block]);
  }

  /**
   * For work that this week took over as done, of which the student did only
   * `doneMinutes`. The rest is planned from now on.
   */
  function bringWorkBack(work: FlexibleTask, doneMinutes: number) {
    if (!handover) return;
    const back = withWorkBack({ handover, tasks }, work, doneMinutes);
    replan({ tasks: back.tasks });
    setHandover(back.handover);
    offerUndo(notDoneMessage(work.title, work.estimatedMinutes - doneMinutes), shown);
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
    setNextWeek(before.nextWeek);
    // A card that the student has closed since then stays closed.
    setHandover((card) => card && before.handover);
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

  /** What an action of the Coach changes in the week on screen, where it leads to `nextState`. */
  function changeOf(nextState: WeeklyCoachState, action: WeeklyCoachAction): Partial<WeekContents> {
    if (action.itemKind === "flexible-task") return { tasks: nextState.tasks };
    const { after, targetId } = action;
    if (isCancellation(action)) return after ? withPutBack(contents, targetId) : withCancelled(contents, targetId);
    return after ? withEvent(contents, after) : withoutEvent(contents, targetId);
  }

  function commitWeeklyCoachAction(nextState: WeeklyCoachState, action: WeeklyCoachAction) {
    replanWithEvents(changeOf(nextState, action), nextState.plan);
    const planned = deadlineOf(action);
    if (planned) removeDraft(planned.id);
  }

  /** Takes a change of the Coach back with `action`. `nextWeekBefore` is the next week from before that change. */
  function undoWeeklyCoachAction(
    nextState: WeeklyCoachState,
    action: WeeklyCoachAction,
    nextWeekBefore: PlannedWeek | undefined,
  ) {
    replan(changeOf(nextState, action), nextState.plan);
    setNextWeek(nextWeekBefore);
    const waiting = deadlineOf(action);
    if (waiting) {
      const draft: ImportedTaskDraft = { ...waiting, confirmationState: "estimate-needed" };
      setDrafts((current) => [...current.filter(({ id }) => id !== draft.id), draft]);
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
    replanWithEvents({ coreFixedEvents: [...coreFixedEvents, ...added] });
  }

  function saveEvent(changed: FixedEvent) {
    replanWithEvents(withEvent(contents, changed));
  }

  function deleteEvent(id: string) {
    replanWithEvents(withoutEvent(contents, id));
  }

  /** For a class or work shift that does not take place this week. The week after has it again. */
  function cancelEvent(event: FixedEvent) {
    replan(withCancelled(contents, event.id));
    offerUndo(cancelledMessage(event, settings.timezone, ahead !== null), shown);
  }

  function putEventBack(id: string) {
    replan(withPutBack(contents, id));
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
    const now = Date.now();
    const { drafts: nextDrafts, ...planned } = withOffers(importTarget.current, offers, settings, now);
    // A task that leaves takes the work along that was done of it.
    const takenOut = restOfWeek(input, plan, now).started
      .filter(({ taskId }) => !planned.tasks.some(({ id }) => id === taskId));
    const changesPlan = changePlan(offers);
    const repeated = nextWeekWith(planned);
    if (changesPlan) replan(planned);
    if (repeated) setNextWeek(repeated.week);
    setDrafts(nextDrafts);
    if (isCanvas) setCalendarDecisions(decidedAfter(calendarDecisions ?? [], offers, now));
    if (offers.some(({ isTaken }) => isTaken)) {
      const message = [importMessage(offers), repeated && importedNextWeekMessage(repeated)].filter(Boolean).join(" ");
      offerUndo(message, changesPlan ? shown : null, takenOut);
    } else {
      setUndo(null);
    }
  }

  /** Adds the deadlines that the student took from a syllabus, for the whole term. */
  function addFromSyllabus(offers: SyllabusOffer[]) {
    setDrafts(withSyllabus(importTarget.current, offers, Date.now()));
    offerUndo(syllabusMessage(offers), null);
  }

  function removeDraft(id: string) {
    setDrafts((current) => current.filter((draft) => draft.id !== id));
    setUndo(null);
  }

  function acceptPlan() {
    setAcceptedPlan({ ...plan, status: "accepted" });
  }

  function currentWeeklyCoachState(): WeeklyCoachState {
    return {
      ...input,
      plan,
      waitingDeadlines: waitingDeadlines(shownDrafts),
      cancelled: cancelled.map(asCancelled),
    };
  }

  // The week that is saved beside the one on screen, if there is one.
  const otherWeek = ahead?.current ?? nextWeek;
  const importTarget: ImportTarget = {
    current: { cancelled, coreFixedEvents, drafts, tasks },
    // Next week also has what the student keeps in this one although the calendar has it no longer.
    decisions: [...calendarDecisions ?? [], ...ahead?.next.calendarDecisions ?? []],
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
    bringWorkBack,
    cancelEvent,
    /** The classes and work shifts that do not take place in the week on screen. */
    cancelled,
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
    hideHandover: () => setHandover(undefined),
    importTarget,
    interruptions: interruptionsOf(rest.started, input.fixedEvents, nextSlot),
    isCurrentWeekOver,
    isDemo,
    isEmpty: isEmptyWeek({ ...contents, drafts: shownDrafts }),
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
    nextWeek,
    planStartAt,
    putEventBack,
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
    undoWeeklyCoachAction,
    week,
  };
}

export type WeeklyPlannerState = ReturnType<typeof useWeeklyPlanner>;
