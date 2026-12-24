import type { WeeklyCommitment } from "./course-planner.ts";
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

/** Which save a stored state comes from: the page that sent it, and that page's count of its saves. */
export type Revision = { page: string; save: number };

/**
 * What a page says with a save or a reset: its own latest save, and the stored
 * one it knows of, null when it found nothing stored. The server refuses it
 * when something else is stored by now.
 */
export type SaveBasis = { replaces: Revision | null; revision: Revision };

/** One week: its events and work, the plan made from them, and what the student would like of it. */
export type PlannedWeek = {
  settings: PlanningSettings;
  coreFixedEvents: FixedEvent[];
  routineExceptions: RoutineExceptions;
  tasks: FlexibleTask[];
  plan: Plan;
  acceptedPlan: Plan | null;
  /** The scheduler or, for an AI plan, the model. */
  planSource: "deterministic" | "claude";
  /** What the student has written about the plan they would like for this week. */
  wishes?: string;
};

/**
 * The current week and, once the student has changed something in it, the week
 * after. A draft has no estimate yet, so it belongs to no week before it has.
 */
export type WeeklyPlannerSnapshot = PlannedWeek & {
  drafts: ImportedTaskDraft[];
  nextWeek?: PlannedWeek;
  /** What the student has decided about items of their Canvas calendar, from `decidedAfter` in calendar-import.ts. */
  calendarDecisions?: string[];
};

export type CoursePlannerSnapshot = {
  selectedIds: string[];
  commitments: WeeklyCommitment[];
};

type LoadResponse<T> = {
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
    (value.wishes === undefined || typeof value.wishes === "string")
  );
}

export function isWeeklyPlannerSnapshot(value: unknown): value is WeeklyPlannerSnapshot {
  return (
    isRecord(value) &&
    Array.isArray(value.drafts) &&
    (value.nextWeek === undefined || isPlannedWeek(value.nextWeek)) &&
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

/** The stored state, null when there is none, and the save it comes from. */
export async function loadPlannerState<T>(scope: PlannerStateScope) {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    cache: "no-store",
    // It covers the answer's body too, not only its start.
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const { revision, schemaVersion, state } = await readResponse<T>(response);
  return { revision, state: schemaVersion === PLANNER_STATE_SCHEMA_VERSION ? state : null };
}

/** Whether the server did what was asked, or "outdated" when something newer is stored. */
async function outcome(response: Response, failure: string): Promise<"done" | "outdated"> {
  if (response.ok) return "done";
  if (response.status === 409) return "outdated";
  const result = await response.json() as { message?: string };
  throw new Error(result.message ?? failure);
}

export async function savePlannerState<T>(scope: PlannerStateScope, state: T, basis: SaveBasis) {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ schemaVersion: PLANNER_STATE_SCHEMA_VERSION, state, ...basis }),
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
