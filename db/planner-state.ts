import { getLoadLensRuntimeEnv } from "./runtime-env.ts";
import { storageFailure } from "./storage-error.ts";

export type PlannerStateScope = "weekly" | "courses";

type PlannerStateRow = {
  schema_version: number;
  payload: string;
  updated_at: string;
};

/**
 * How long a saved plan may go unopened before the daily job deletes it. The
 * owner chose one year (T10), which is also how long the owner cookie lasts
 * after a browser's last visit.
 */
export const UNUSED_PLAN_RETENTION_DAYS = 365;

/**
 * The most plans one run of the daily job deletes. Each deleted plan costs
 * about two D1 row writes (the row and its primary key's index entry), so a
 * run stays well inside the free allowance of 100,000 a day that saves also
 * need. Any more wait for the next day's run.
 */
export const CLEANUP_BATCH_SIZE = 2000;

// The planner_states table comes from the migrations in drizzle/, never from
// this code. Without them each call fails with "no such table", and the route
// logs how to apply them (db/storage-error.ts).
function plannerDatabase() {
  const d1 = getLoadLensRuntimeEnv()?.DB;
  if (!d1) throw new Error("LoadLens storage is unavailable.");
  return d1;
}

function selectPlannerState(
  d1: ReturnType<typeof plannerDatabase>,
  ownerId: string,
  scope: PlannerStateScope,
) {
  return d1
    .prepare(
      "SELECT schema_version, payload, updated_at FROM planner_states WHERE owner_id = ? AND scope = ?",
    )
    .bind(ownerId, scope)
    .first<PlannerStateRow>();
}

/**
 * Reads a saved plan and marks it opened, which keeps it from the daily job.
 * The mark moves at most once a day, so most reads write nothing. A failed
 * mark is logged and the plan still opens: a failed load would leave the
 * student without their plan.
 */
export async function readPlannerState(
  ownerId: string,
  scope: PlannerStateScope,
): Promise<PlannerStateRow | null> {
  const d1 = plannerDatabase();
  const row = await d1
    .prepare(`
      SELECT schema_version, payload, updated_at,
        opened_at < datetime('now', '-1 day') AS mark_due
      FROM planner_states WHERE owner_id = ? AND scope = ?
    `)
    .bind(ownerId, scope)
    .first<PlannerStateRow & { mark_due: number }>();
  if (!row) return null;
  if (row.mark_due) {
    try {
      await d1
        .prepare("UPDATE planner_states SET opened_at = CURRENT_TIMESTAMP WHERE owner_id = ? AND scope = ?")
        .bind(ownerId, scope)
        .run();
    } catch (error) {
      const failure = storageFailure("Marking a saved plan opened failed", error);
      console.warn(failure.message, failure.details);
    }
  }
  return { schema_version: row.schema_version, payload: row.payload, updated_at: row.updated_at };
}

/** Saves a plan, which also counts as opening it. */
export async function writePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
  schemaVersion: number,
  payload: string,
) {
  const d1 = plannerDatabase();
  await d1
    .prepare(`
      INSERT INTO planner_states (owner_id, scope, schema_version, payload, updated_at, opened_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
      ON CONFLICT(owner_id, scope) DO UPDATE SET
        schema_version = excluded.schema_version,
        payload = excluded.payload,
        updated_at = CURRENT_TIMESTAMP,
        opened_at = CURRENT_TIMESTAMP
    `)
    .bind(ownerId, scope, schemaVersion, payload)
    .run();
  return selectPlannerState(d1, ownerId, scope);
}

export async function deletePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
) {
  const d1 = plannerDatabase();
  await d1
    .prepare("DELETE FROM planner_states WHERE owner_id = ? AND scope = ?")
    .bind(ownerId, scope)
    .run();
}

/**
 * The daily job (worker/index.ts): deletes up to CLEANUP_BATCH_SIZE plans
 * that no browser has opened for UNUSED_PLAN_RETENTION_DAYS before
 * `scheduledTime`, and returns how many it deleted. It waits one day more,
 * because a plan's opened mark can lag its last opening by up to a day, so
 * it never deletes a plan opened within the last year.
 */
export async function deleteUnusedPlannerStates(scheduledTime: number) {
  const d1 = plannerDatabase();
  const result = await d1
    .prepare(`
      DELETE FROM planner_states WHERE rowid IN (
        SELECT rowid FROM planner_states
        WHERE opened_at < datetime(?, 'unixepoch', ?)
        LIMIT ?
      )
    `)
    .bind(
      Math.floor(scheduledTime / 1000),
      `-${UNUSED_PLAN_RETENTION_DAYS + 1} days`,
      CLEANUP_BATCH_SIZE,
    )
    .run();
  return result.meta.changes;
}
