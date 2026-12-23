import type { ClaudeScheduleNarrative } from "./claude-schedule.ts";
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

/** The Weekly Planner shows no week until its load ends, so a load that hangs must fail. */
const LOAD_TIMEOUT_MS = 10_000;

/**
 * "load-failed": the saved state did not load, so the planner shows the state
 * it starts with and saves nothing until a later load succeeds.
 */
export type PersistenceStatus = "loading" | "saving" | "saved" | "error" | "load-failed";

export type WeeklyPlannerSnapshot = {
  settings: PlanningSettings;
  coreFixedEvents: FixedEvent[];
  routineExceptions: RoutineExceptions;
  tasks: FlexibleTask[];
  drafts: ImportedTaskDraft[];
  plan: Plan;
  acceptedPlan: Plan | null;
  planSource: "deterministic" | "claude";
  claudeExplanation: ClaudeScheduleNarrative | null;
  claudeQualityScore: number | null;
  claudeGenerationAttempts: number | null;
  workspaceView?: "week" | "courses";
};

export type CoursePlannerSnapshot = {
  selectedIds: string[];
  commitments: WeeklyCommitment[];
};

type LoadResponse<T> = {
  state: T | null;
  schemaVersion: number | null;
  updatedAt: string | null;
  message?: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function isWeeklyPlannerSnapshot(value: unknown): value is WeeklyPlannerSnapshot {
  if (!isRecord(value)) return false;
  return (
    isRecord(value.settings) &&
    Array.isArray(value.coreFixedEvents) &&
    isRecord(value.routineExceptions) &&
    Array.isArray(value.tasks) &&
    Array.isArray(value.drafts) &&
    isRecord(value.plan) &&
    (value.acceptedPlan === null || isRecord(value.acceptedPlan)) &&
    (value.planSource === "deterministic" || value.planSource === "claude") &&
    (value.workspaceView === undefined ||
      value.workspaceView === "week" ||
      value.workspaceView === "courses")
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

export async function loadPlannerState<T>(scope: "weekly" | "courses") {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    cache: "no-store",
    // It covers the answer's body too, not only its start.
    signal: AbortSignal.timeout(LOAD_TIMEOUT_MS),
  });
  const result = await readResponse<T>(response);
  return result.schemaVersion === PLANNER_STATE_SCHEMA_VERSION
    ? result.state
    : null;
}

export async function savePlannerState<T>(
  scope: "weekly" | "courses",
  state: T,
) {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      schemaVersion: PLANNER_STATE_SCHEMA_VERSION,
      state,
    }),
  });
  if (!response.ok) {
    const result = await response.json() as { message?: string };
    throw new Error(result.message ?? "LoadLens could not save your changes.");
  }
}

export async function clearPlannerState(scope: "weekly" | "courses") {
  const response = await fetch(`/api/planner-state?scope=${scope}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const result = await response.json() as { message?: string };
    throw new Error(result.message ?? "LoadLens could not reset saved data.");
  }
}
