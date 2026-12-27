import type { WeeklyCommitment } from "./course-planner.ts";
import type { PlannerWeek } from "./planner-week.ts";
import type { RoutineExceptions } from "./routines.ts";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  Plan,
  PlanningSettings,
} from "./types.ts";

export const PLANNER_STATE_SCHEMA_VERSION = 1;

/**
 * The Weekly Planner shows no week until its load ends, and a reset waits for
 * a save on its way, so a request that hangs must fail.
 */
const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Browsers let a request go on after its page has closed only when it holds at
 * most 64 KiB. This leaves some room for what else the page still sends.
 */
const MAX_BYTES_AFTER_CLOSING = 60_000;

export type PlannerStateScope = "weekly" | "courses";

export function isPlannerStateScope(value: unknown): value is PlannerStateScope {
  return value === "weekly" || value === "courses";
}

/**
 * "load-failed": the saved state did not load, so the planner shows the state
 * it starts with and saves nothing until a later load succeeds.
 * "outdated": another page has saved a newer state since this one loaded, so
 * this one saves nothing more. Loading the page again shows the newer state.
 */
export type PersistenceStatus = "loading" | "saving" | "saved" | "error" | "load-failed" | "outdated";

/** Whether the planner on screen is the one that is stored for the student, with their latest changes. */
export function showsStoredPlanner(status: PersistenceStatus) {
  return status !== "load-failed" && status !== "outdated";
}

/** Whether a page may say that it saves what the student does, or has to say that it does not. */
export function savesChanges(status: PersistenceStatus) {
  return status !== "error" && showsStoredPlanner(status);
}

/** Which save a stored state comes from: the page that sent it, and that page's count of its saves. */
export type Revision = { page: string; save: number };

/**
 * What a page says with a save or a reset: whose planner it has loaded, its own
 * latest save, and the stored one it knows of, null when it found nothing
 * stored. The server refuses it when something else is stored by now, or when
 * the browser has signed in or out since.
 */
export type SaveBasis = {
  /** The mark that the server gave with the load (ownerMark in lib/server/owner.ts). */
  owner: string;
  replaces: Revision | null;
  revision: Revision;
};

/** One week: its events and work, the plan made from them, and what the student would like of it. */
export type PlannedWeek = {
  settings: PlanningSettings;
  coreFixedEvents: FixedEvent[];
  /** The classes and work shifts that do not take place this week. The week after has them again. */
  cancelled?: FixedEvent[];
  routineExceptions: RoutineExceptions;
  tasks: FlexibleTask[];
  plan: Plan;
  acceptedPlan: Plan | null;
  /** The scheduler or, for an AI plan, the model. */
  planSource: "deterministic" | "claude";
  /** The local plan that the AI plan on screen took the place of. A week from before LoadLens kept it has none. */
  localPlan?: Plan;
  /** What the student has written about the plan they would like for this week. */
  wishes?: string;
};

/** What came along into a new week and what stayed behind, each by title. */
export type Handover = {
  endedWeek: PlannerWeek;
  /** Whether the student had planned the new week before it started. */
  isPlanned: boolean;
  /** Classes and work shifts, on the same weekday at the same time. */
  repeated: string[];
  /** Tasks with work left and time before their deadline. */
  stillToDo: string[];
  /** Tasks that are still due, but whose planned time has all gone by. */
  done: string[];
  /**
   * The planned work of every task that is still due, whose time has gone by. It
   * counts as done until the student says that it was not. A hand-over that an
   * earlier version of LoadLens saved has none.
   */
  doneWork?: FlexibleTask[];
  /** Tasks and drafts with work left and no time before their deadline. */
  tooLate: string[];
  /** Events that happened once. */
  oneOff: string[];
};

/**
 * The current week and, once the student has changed something in it, the week
 * after. A draft has no estimate yet, so it belongs to no week before it has.
 */
export type WeeklyPlannerSnapshot = PlannedWeek & {
  drafts: ImportedTaskDraft[];
  nextWeek?: PlannedWeek;
  /** How the current week took the place of the one before it, until the student has read that. */
  handover?: Handover;
  /** What the student has decided about items of their Canvas calendar, from `decidedAfter` in calendar-import.ts. */
  calendarDecisions?: string[];
};

export type CoursePlannerSnapshot = {
  selectedIds: string[];
  commitments: WeeklyCommitment[];
};

type LoadResponse<T> = {
  owner: string;
  state: T | null;
  schemaVersion: number | null;
  updatedAt: string | null;
  revision: Revision | null;
  message?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPlannedWeek(value: unknown): value is PlannedWeek {
  return (
    isRecord(value) &&
    isRecord(value.settings) &&
    Array.isArray(value.coreFixedEvents) &&
    isRecord(value.routineExceptions) &&
    Array.isArray(value.tasks) &&
    isRecord(value.plan) &&
    (value.acceptedPlan === null || isRecord(value.acceptedPlan)) &&
    (value.planSource === "deterministic" || value.planSource === "claude") &&
    (value.localPlan === undefined || isRecord(value.localPlan)) &&
    (value.wishes === undefined || typeof value.wishes === "string")
  );
}

export function isWeeklyPlannerSnapshot(value: unknown): value is WeeklyPlannerSnapshot {
  return (
    isRecord(value) &&
    Array.isArray(value.drafts) &&
    (value.nextWeek === undefined || isPlannedWeek(value.nextWeek)) &&
    (value.handover === undefined || isRecord(value.handover)) &&
    (value.calendarDecisions === undefined || Array.isArray(value.calendarDecisions)) &&
    isPlannedWeek(value)
  );
}

export function isCoursePlannerSnapshot(value: unknown): value is CoursePlannerSnapshot {
  return (
    isRecord(value) &&
    Array.isArray(value.selectedIds) &&
    value.selectedIds.every((id) => typeof id === "string") &&
    Array.isArray(value.commitments)
  );
}

async function readResponse<T>(response: Response) {
  const result = await response.json() as LoadResponse<T>;
  if (!response.ok) {
    throw new Error(result.message ?? "LoadLens storage is unavailable.");
  }
  return result;
}

/**
 * The stored state, null when there is none, whether this version of LoadLens can
 * read it, the save it comes from, and the mark of its owner.
 */
export async function loadPlannerState<T>(scope: PlannerStateScope) {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    cache: "no-store",
    // It covers the answer's body too, not only its start.
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const { owner, revision, schemaVersion, state } = await readResponse<T>(response);
  const isReadable = state === null || schemaVersion === PLANNER_STATE_SCHEMA_VERSION;
  return { isReadable, owner, revision, state };
}

/** Whether the server did what was asked, or "outdated" when something newer is stored. */
async function outcome(response: Response, failure: string): Promise<"done" | "outdated"> {
  if (response.ok) return "done";
  if (response.status === 409) return "outdated";
  const result = await response.json() as { message?: string };
  throw new Error(result.message ?? failure);
}

/** Saves a state. With `isLeaving` the request goes on when the page closes, unless the state is too large for that. */
export async function savePlannerState<T>(
  scope: PlannerStateScope,
  state: T,
  basis: SaveBasis,
  { isLeaving }: { isLeaving: boolean },
) {
  const body = JSON.stringify({ schemaVersion: PLANNER_STATE_SCHEMA_VERSION, state, ...basis });
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body,
    keepalive: isLeaving && new TextEncoder().encode(body).length <= MAX_BYTES_AFTER_CLOSING,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return outcome(response, "LoadLens could not save your changes.");
}

/** Deletes the stored state. A page whose state did not load gives no basis, and deletes what is there. */
export async function clearPlannerState(scope: PlannerStateScope, basis: SaveBasis | null) {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    method: "DELETE",
    ...(basis && { headers: { "content-type": "application/json" }, body: JSON.stringify(basis) }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  return outcome(response, "LoadLens could not reset saved data.");
}
