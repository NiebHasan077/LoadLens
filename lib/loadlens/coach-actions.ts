import type { CourseCoachState, WeeklyCoachState } from "./coach-context.ts";
import type {
  CoachChanges,
  CoachOperation,
  CoachProposalIntent,
} from "./coach-contracts.ts";
import type {
  WeeklyCommitment,
  WeeklyEffort,
  WeekdayIndex,
} from "./course-planner.ts";
import type { FixedEvent, FlexibleTask, PlanningSettings } from "./types.ts";
import {
  CALENDAR_START_MINUTE,
  LATEST_EDITABLE_MINUTE,
  weekDatesLabel,
} from "./calendar-display.ts";
import { splittingOf, taskWithEstimate } from "./estimate.ts";
import type { ImportedDeadline, WaitingDeadline } from "./later-work.ts";
import { canBeCancelled } from "./new-week.ts";
import { weekOf } from "./planner-week.ts";
import { withEstimate } from "./replan.ts";
import { problemWithTask } from "./task-form.ts";
import { asCancelled } from "./week-events.ts";
import { localDate } from "./zoned-time.ts";

/** What an action does to its item. An event that is cancelled leaves the week, as one that is deleted does. */
type ActionOperation = Exclude<CoachOperation, "cancel">;

type WeeklyFixedEventAction = {
  planner: "weekly";
  itemKind: "fixed-event";
  operation: ActionOperation;
  targetId: string;
  originalIndex: number | null;
  before: FixedEvent | null;
  after: FixedEvent | null;
  /** The event only does not take place this time, or takes place after all. The week after has it. */
  isCancellation?: true;
};

type WeeklyFlexibleTaskAction = {
  planner: "weekly";
  itemKind: "flexible-task";
  operation: ActionOperation;
  targetId: string;
  originalIndex: number | null;
  before: FlexibleTask | null;
  after: FlexibleTask | null;
  /** What the task was before it had an estimate. It waits again once the task is taken back. */
  waiting?: ImportedDeadline;
};

type CourseCommitmentAction = {
  planner: "courses";
  itemKind: "weekly-commitment";
  operation: ActionOperation;
  targetId: string;
  originalIndex: number | null;
  before: WeeklyCommitment | null;
  after: WeeklyCommitment | null;
};

export type WeeklyCoachAction = WeeklyFixedEventAction | WeeklyFlexibleTaskAction;
export type CourseCoachAction = CourseCommitmentAction;
export type ValidatedCoachAction = WeeklyCoachAction | CourseCoachAction;

/**
 * Whether a change is about what a calendar or a syllabus says of some work: its name, its deadline,
 * or that there is such work. That stays as it is there. A model may repeat the name and the deadline.
 */
export function changesWhatIsImported(
  { deadlineAt, title }: Pick<FlexibleTask, "deadlineAt" | "title">,
  { changes, operation }: CoachProposalIntent,
) {
  const isRenamed = changes.title !== null && changes.title.trim().toLowerCase() !== title.toLowerCase();
  const isMoved = changes.deadlineAt !== null && Date.parse(changes.deadlineAt) !== Date.parse(deadlineAt);
  return operation === "delete" || isRenamed || isMoved;
}

/** Whether a change is about one week alone: a class or work shift that is cancelled, or takes place after all. */
export function isCancellation(action: ValidatedCoachAction) {
  return action.itemKind === "fixed-event" && action.isCancellation === true;
}

/** The deadline that a change plans, or lets wait for an estimate again, if it does either. */
export function deadlineOf(action: ValidatedCoachAction) {
  return action.itemKind === "flexible-task" ? action.waiting : undefined;
}

const FIXED_EVENT_FIELDS = new Set<keyof CoachChanges>([
  "title",
  "startAt",
  "endAt",
  "category",
  "location",
]);
const FLEXIBLE_TASK_FIELDS = new Set<keyof CoachChanges>([
  "title",
  "earliestStartAt",
  "deadlineAt",
  "estimatedMinutes",
  "priority",
  "splittingAllowed",
  "minimumBlockMinutes",
  "preferredLocation",
]);
const WEEKLY_COMMITMENT_FIELDS = new Set<keyof CoachChanges>([
  "title",
  "days",
  "startMinute",
  "endMinute",
  "effort",
]);

const MANUAL_SOURCE = {
  kind: "manual" as const,
  label: "Student entered through LoadLens Coach",
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

function changedKeys(changes: CoachChanges) {
  return (Object.keys(changes) as (keyof CoachChanges)[]).filter(
    (key) => changes[key] !== null,
  );
}

function assertAllowedChanges(changes: CoachChanges, allowed: ReadonlySet<keyof CoachChanges>) {
  const disallowed = changedKeys(changes).find((key) => !allowed.has(key));
  if (disallowed) {
    throw new Error(`${disallowed} is not allowed for this item`);
  }
}

function assertIntentShape(intent: CoachProposalIntent) {
  if (intent.operation === "create" && intent.targetId !== null) {
    throw new Error("A create request cannot target an existing item");
  }
  if (intent.operation !== "create" && (typeof intent.targetId !== "string" || !intent.targetId)) {
    throw new Error("An update or delete request must target exactly one item");
  }
  if ((intent.operation === "delete" || intent.operation === "cancel") && changedKeys(intent.changes).length > 0) {
    throw new Error(`A ${intent.operation} request cannot also contain field changes`);
  }
}

function actionOperation({ operation }: CoachProposalIntent): ActionOperation {
  if (operation === "cancel") throw new Error("Only a class or a work shift can be cancelled");
  return operation;
}

function assertUpdateHasChanges(intent: CoachProposalIntent) {
  if (intent.operation === "update" && changedKeys(intent.changes).length === 0) {
    throw new Error("An update request must contain at least one change");
  }
}

function requireText(value: string | null, field: string) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`${field} is required`);
  }
  return value.trim();
}

function requireNumber<T extends number>(value: T | null, field: string): T {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} is required`);
  }
  return value;
}

function assertUniqueId(id: string | undefined, existingIds: readonly string[]) {
  if (!id || id.trim().length === 0) {
    throw new Error("A new item id is required");
  }
  if (existingIds.includes(id)) {
    throw new Error("The new item id is already in use");
  }
  return id;
}

/** A change that LoadLens understood and cannot make. Its message tells the student why. */
export class CoachChangeProblem extends Error {}

function weekOnScreen(settings: PlanningSettings) {
  return `${weekDatesLabel(weekOf(settings))}, the week on screen`;
}

/** An event may take place at any hour of the week's seven days, and end after them. */
function assertEvent({ endAt, startAt }: FixedEvent, settings: PlanningSettings) {
  if (Date.parse(startAt) >= Date.parse(endAt)) {
    throw new CoachChangeProblem("The event must end after it starts.");
  }
  if (!weekOf(settings).dates.includes(localDate(startAt, settings.timezone))) {
    throw new CoachChangeProblem(
      `That time is outside ${weekOnScreen(settings)}. Which day and time in it should I use?`,
    );
  }
}

/** A task keeps to the rules of the task form and can start in the week. It may be due after it. */
function assertTask(task: FlexibleTask, settings: PlanningSettings) {
  const problem = problemWithTask(task);
  if (problem) throw new CoachChangeProblem(problem);
  if (Date.parse(task.earliestStartAt) >= Date.parse(settings.horizonEndAt)) {
    throw new CoachChangeProblem(
      `This task could only start after ${weekOnScreen(settings)}. Which earlier start should I use?`,
    );
  }
  if (Date.parse(task.deadlineAt) <= Date.parse(settings.horizonStartAt)) {
    throw new CoachChangeProblem(
      `That deadline is before the first study hour of ${weekOnScreen(settings)}. Which later one should I use?`,
    );
  }
}

function buildFixedEvent(
  id: string,
  changes: CoachChanges,
  previous: FixedEvent | null,
  state: WeeklyCoachState,
): FixedEvent {
  const next: FixedEvent = {
    id,
    title: changes.title === null ? requireText(previous?.title ?? null, "Title") : requireText(changes.title, "Title"),
    startAt: changes.startAt ?? requireText(previous?.startAt ?? null, "Start time"),
    endAt: changes.endAt ?? requireText(previous?.endAt ?? null, "End time"),
    category: changes.category ?? previous?.category ?? (() => { throw new Error("Category is required"); })(),
    source: previous?.source ? clone(previous.source) : MANUAL_SOURCE,
  };
  const location = changes.location ?? previous?.location;
  if (location) next.location = location;
  assertEvent(next, state.settings);
  return next;
}

/**
 * How a task with another length is split. Where LoadLens has chosen that for a deadline from elsewhere,
 * it chooses again, and what the student has chosen stays as far as it goes with the new length.
 */
function splittingAtLength(task: FlexibleTask, estimatedMinutes: number) {
  const { source, splitting } = task;
  const chosen = splittingOf(task.estimatedMinutes);
  const isAsChosen = splitting.allowed
    ? chosen.allowed && chosen.minimumBlockMinutes === splitting.minimumBlockMinutes
    : !chosen.allowed;
  return source.kind !== "manual" && isAsChosen
    ? splittingOf(estimatedMinutes)
    : withEstimate(task, estimatedMinutes).splitting;
}

function nextSplitting(changes: CoachChanges, previous: FlexibleTask | null): FlexibleTask["splitting"] {
  const before = previous && changes.estimatedMinutes !== null
    ? splittingAtLength(previous, changes.estimatedMinutes)
    : previous?.splitting;
  // Blocks of at least some length are blocks, so the work may be split.
  const allowed = changes.splittingAllowed ?? (changes.minimumBlockMinutes !== null || before?.allowed);
  if (allowed === undefined) throw new Error("Splitting preference is required");
  if (!allowed) return { allowed: false };
  const previousMinimum = before?.allowed ? before.minimumBlockMinutes : null;
  const minimumBlockMinutes = changes.minimumBlockMinutes ?? previousMinimum;
  if (minimumBlockMinutes === null) {
    throw new CoachChangeProblem("How long should each block of this work be at least?");
  }
  return { allowed: true, minimumBlockMinutes };
}

function buildFlexibleTask(
  id: string,
  changes: CoachChanges,
  previous: FlexibleTask | null,
  state: WeeklyCoachState,
): FlexibleTask {
  const next: FlexibleTask = {
    id,
    title: changes.title === null ? requireText(previous?.title ?? null, "Title") : requireText(changes.title, "Title"),
    earliestStartAt: changes.earliestStartAt ?? requireText(previous?.earliestStartAt ?? null, "Earliest start"),
    deadlineAt: changes.deadlineAt ?? requireText(previous?.deadlineAt ?? null, "Deadline"),
    estimatedMinutes: changes.estimatedMinutes ?? requireNumber(previous?.estimatedMinutes ?? null, "Estimated minutes"),
    priority: changes.priority ?? previous?.priority ?? (() => { throw new Error("Priority is required"); })(),
    splitting: nextSplitting(changes, previous),
    source: previous?.source ? clone(previous.source) : MANUAL_SOURCE,
    estimateConfirmed: previous?.estimateConfirmed ?? true,
  };
  const preferredLocation = changes.preferredLocation ?? previous?.preferredLocation;
  if (preferredLocation) next.preferredLocation = preferredLocation;
  assertTask(next, state.settings);
  return next;
}

function buildCommitment(
  id: string,
  changes: CoachChanges,
  previous: WeeklyCommitment | null,
): WeeklyCommitment {
  const previousFirstMeeting = previous?.meetings[0];
  const days = changes.days ?? previous?.meetings.map((meeting) => meeting.day) ?? null;
  if (!days || days.length === 0) throw new Error("At least one weekday is required");
  if (new Set(days).size !== days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 4)) {
    throw new Error("Weekdays must be unique values from Monday through Friday");
  }
  const startMinute = changes.startMinute ?? previousFirstMeeting?.startMinute ?? null;
  const endMinute = changes.endMinute ?? previousFirstMeeting?.endMinute ?? null;
  if (
    startMinute === null ||
    endMinute === null ||
    !Number.isInteger(startMinute) ||
    !Number.isInteger(endMinute) ||
    startMinute < CALENDAR_START_MINUTE ||
    endMinute > LATEST_EDITABLE_MINUTE ||
    startMinute >= endMinute
  ) {
    throw new Error("Commitment time must fit between 6 AM and midnight");
  }
  const effort = changes.effort ?? previous?.effort;
  if (!effort) throw new Error("Workload effort is required");
  return {
    id,
    title: changes.title === null ? requireText(previous?.title ?? null, "Title") : requireText(changes.title, "Title"),
    meetings: days.map((day) => ({ day: day as WeekdayIndex, startMinute, endMinute })),
    effort: effort as WeeklyEffort,
    source: previous?.source ?? "student",
  };
}

/**
 * A deadline that waits for an estimate becomes a task, as the planner makes one of it, with what
 * else the student has said of the work. Its name and its deadline stay those of its calendar.
 */
function planWaitingDeadline(
  state: WeeklyCoachState,
  { source, ...deadline }: WaitingDeadline,
  { changes, operation }: CoachProposalIntent,
): WeeklyFlexibleTaskAction {
  if (operation !== "update" || !source) throw new Error("The requested item is read-only");
  assertAllowedChanges(changes, FLEXIBLE_TASK_FIELDS);
  const { settings } = state;
  if (Date.parse(deadline.deadlineAt) <= Date.parse(settings.horizonStartAt)) {
    throw new CoachChangeProblem(
      `${deadline.title} is due before the first study hour of ${weekOnScreen(settings)}, so there is no time for its work.`,
    );
  }
  const waiting: ImportedDeadline = { ...deadline, source };
  const planned = taskWithEstimate(waiting, {
    estimatedMinutes: requireNumber(changes.estimatedMinutes, "Estimated minutes"),
    priority: "must",
  }, settings);
  return {
    planner: "weekly",
    itemKind: "flexible-task",
    operation: "create",
    targetId: waiting.id,
    originalIndex: null,
    before: null,
    after: buildFlexibleTask(waiting.id, { ...changes, title: null, deadlineAt: null }, planned, state),
    waiting: clone(waiting),
  };
}

export function validateWeeklyCoachIntent(
  state: WeeklyCoachState,
  intent: CoachProposalIntent,
  options: { newItemId?: string } = {},
): WeeklyCoachAction {
  assertIntentShape(intent);
  const waiting = state.waitingDeadlines?.find(({ id }) => id === intent.targetId);
  if (waiting) return planWaitingDeadline(state, waiting, intent);
  if (intent.itemKind !== "fixed-event" && intent.itemKind !== "flexible-task") {
    throw new Error("That item kind is not editable in the Weekly planner");
  }
  const existingIds = [...state.fixedEvents, ...state.tasks].map((item) => item.id);
  const targetId = intent.operation === "create"
    ? assertUniqueId(options.newItemId, existingIds)
    : intent.targetId as string;

  if (intent.itemKind === "fixed-event") {
    assertAllowedChanges(intent.changes, FIXED_EVENT_FIELDS);
    const before = intent.operation === "create"
      ? null
      : state.fixedEvents.find((event) => event.id === targetId) ?? null;
    if (intent.operation !== "create" && !before) throw new Error("The requested item was not found");
    const cancels = intent.operation === "cancel";
    if (before && !(cancels ? canBeCancelled(before) : before.source.kind === "manual")) {
      throw new Error("The requested item is read-only");
    }
    assertUpdateHasChanges(intent);
    const after = cancels || intent.operation === "delete"
      ? null
      : buildFixedEvent(targetId, intent.changes, before, state);
    return {
      planner: "weekly",
      itemKind: "fixed-event",
      operation: cancels ? "delete" : actionOperation(intent),
      targetId,
      originalIndex: before ? state.fixedEvents.findIndex((event) => event.id === targetId) : null,
      before: clone(before),
      after: clone(after),
      ...(cancels && { isCancellation: true }),
    };
  }

  assertAllowedChanges(intent.changes, FLEXIBLE_TASK_FIELDS);
  const before = intent.operation === "create"
    ? null
    : state.tasks.find((task) => task.id === targetId) ?? null;
  if (intent.operation !== "create" && !before) throw new Error("The requested item was not found");
  const isImported = before !== null && before.source.kind !== "manual";
  if (isImported && changesWhatIsImported(before, intent)) throw new Error("That part of the requested item is read-only");
  assertUpdateHasChanges(intent);
  const changes = isImported ? { ...intent.changes, title: null, deadlineAt: null } : intent.changes;
  const after = intent.operation === "delete"
    ? null
    : buildFlexibleTask(targetId, changes, before, state);
  return {
    planner: "weekly",
    itemKind: "flexible-task",
    operation: actionOperation(intent),
    targetId,
    originalIndex: before ? state.tasks.findIndex((task) => task.id === targetId) : null,
    before: clone(before),
    after: clone(after),
  };
}

export function validateCourseCoachIntent(
  state: CourseCoachState,
  intent: CoachProposalIntent,
  options: { newItemId?: string } = {},
): CourseCoachAction {
  assertIntentShape(intent);
  if (intent.itemKind !== "weekly-commitment") {
    throw new Error("Official course meetings are read-only");
  }
  assertAllowedChanges(intent.changes, WEEKLY_COMMITMENT_FIELDS);
  const existingIds = [
    ...state.selectedCourses.map((course) => course.id),
    ...state.commitments.map((commitment) => commitment.id),
  ];
  const targetId = intent.operation === "create"
    ? assertUniqueId(options.newItemId, existingIds)
    : intent.targetId as string;
  const before = intent.operation === "create"
    ? null
    : state.commitments.find((commitment) => commitment.id === targetId) ?? null;
  if (intent.operation !== "create" && !before) throw new Error("The requested item was not found");
  assertUpdateHasChanges(intent);
  const after = intent.operation === "delete"
    ? null
    : buildCommitment(targetId, intent.changes, before);
  return {
    planner: "courses",
    itemKind: "weekly-commitment",
    operation: actionOperation(intent),
    targetId,
    originalIndex: before ? state.commitments.findIndex((commitment) => commitment.id === targetId) : null,
    before: clone(before),
    after: clone(after),
  };
}

function replaceOrInsert<T extends { id: string }>(
  items: readonly T[],
  targetId: string,
  after: T | null,
  originalIndex: number | null,
) {
  const existingIndex = items.findIndex((item) => item.id === targetId);
  if (existingIndex >= 0) {
    if (!after) return items.filter((item) => item.id !== targetId);
    return items.map((item, index) => index === existingIndex ? clone(after) : item);
  }
  if (!after) return [...items];
  const insertionIndex = originalIndex === null
    ? items.length
    : Math.max(0, Math.min(originalIndex, items.length));
  return [
    ...items.slice(0, insertionIndex),
    clone(after),
    ...items.slice(insertionIndex),
  ];
}

export function applyWeeklyCoachAction(
  state: WeeklyCoachState,
  action: WeeklyCoachAction,
): WeeklyCoachState {
  if (action.planner !== "weekly") throw new Error("This action does not belong to the Weekly planner");
  if (action.itemKind === "fixed-event") {
    const fixedEvents = replaceOrInsert(
      state.fixedEvents,
      action.targetId,
      action.after,
      action.originalIndex,
    );
    if (!isCancellation(action)) return { ...state, fixedEvents };
    const others = (state.cancelled ?? []).filter(({ id }) => id !== action.targetId);
    return { ...state, fixedEvents, cancelled: action.before ? [...others, asCancelled(action.before)] : others };
  }
  const tasks = replaceOrInsert(
    state.tasks,
    action.targetId,
    action.after,
    action.originalIndex,
  );
  const { after, waiting } = action;
  if (!waiting) return { ...state, tasks };
  const others = (state.waitingDeadlines ?? []).filter(({ id }) => id !== waiting.id);
  return { ...state, tasks, waitingDeadlines: after ? others : [...others, clone(waiting)] };
}

export function applyCourseCoachAction(
  state: CourseCoachState,
  action: CourseCoachAction,
): CourseCoachState {
  if (action.planner !== "courses") throw new Error("This action does not belong to the Course planner");
  const commitments = replaceOrInsert(
    state.commitments,
    action.targetId,
    action.after,
    action.originalIndex,
  );
  return { ...state, commitments };
}

export function invertCoachAction<T extends ValidatedCoachAction>(action: T): T {
  const operation = action.operation === "create"
    ? "delete"
    : action.operation === "delete"
      ? "create"
      : "update";
  return {
    ...action,
    operation,
    before: clone(action.after),
    after: clone(action.before),
  } as T;
}
