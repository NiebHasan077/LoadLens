import type { PlannerStateScope, Revision, SaveBasis } from "../lib/loadlens/persistence.ts";
import { getLoadLensRuntimeEnv } from "./runtime-env.ts";
import { storageFailure } from "./storage-error.ts";

type SavedPlan = {
  payload: string;
  revision: Revision;
  schemaVersion: number;
  updatedAt: string;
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

// Whether a stored plan is one that the page behind a SaveBasis knows of: the
// one it says it replaces, or an earlier save of its own. The second part is
// for a page that never heard back about that save. The same count passes too,
// since a browser may send a request again when its connection drops.
const KNOWN_TO_PAGE = "((saved_by = ? AND save_number = ?) OR (saved_by = ? AND save_number <= ?))";

function knownToPage({ replaces, revision }: SaveBasis) {
  return [replaces?.page ?? null, replaces?.save ?? null, revision.page, revision.save];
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
): Promise<SavedPlan | null> {
  const d1 = plannerDatabase();
  const row = await d1
    .prepare(`
      SELECT schema_version, payload, updated_at, saved_by, save_number,
        opened_at < datetime('now', '-1 day') AS mark_due
      FROM planner_states WHERE owner_id = ? AND scope = ?
    `)
    .bind(ownerId, scope)
    .first<{
      schema_version: number;
      payload: string;
      updated_at: string;
      saved_by: string;
      save_number: number;
      mark_due: number;
    }>();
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
  return {
    payload: row.payload,
    revision: { page: row.saved_by, save: row.save_number },
    schemaVersion: row.schema_version,
    updatedAt: row.updated_at,
  };
}

/**
 * Saves a plan, which also counts as opening it. Returns false, and changes
 * nothing, when the stored plan is not one that the sending page knows of:
 * another page has saved since, or deleted the plan that this one replaces.
 */
export async function writePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
  schemaVersion: number,
  payload: string,
  basis: SaveBasis,
): Promise<boolean> {
  const d1 = plannerDatabase();
  const { page, save } = basis.revision;
  const update = await d1
    .prepare(`
      UPDATE planner_states SET
        schema_version = ?,
        payload = ?,
        saved_by = ?,
        save_number = ?,
        updated_at = CURRENT_TIMESTAMP,
        opened_at = CURRENT_TIMESTAMP
      WHERE owner_id = ? AND scope = ? AND ${KNOWN_TO_PAGE}
    `)
    .bind(schemaVersion, payload, page, save, ownerId, scope, ...knownToPage(basis))
    .run();
  if (update.meta.changes > 0) return true;
  if (basis.replaces) return false;

  // The page found nothing stored. Of several such pages the first one wins.
  const insert = await d1
    .prepare(`
      INSERT INTO planner_states (owner_id, scope, schema_version, payload, saved_by, save_number)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(owner_id, scope) DO NOTHING
    `)
    .bind(ownerId, scope, schemaVersion, payload, page, save)
    .run();
  return insert.meta.changes > 0;
}

/**
 * Deletes a saved plan. Returns false, and keeps it, when `basis` is given and
 * the stored plan is not one that the page behind it knows of. A page whose
 * plan did not load gives none, because it knows of no plan.
 */
export async function deletePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
  basis: SaveBasis | null,
): Promise<boolean> {
  const d1 = plannerDatabase();
  const deleted = await d1
    .prepare(`DELETE FROM planner_states WHERE owner_id = ? AND scope = ? ${basis ? `AND ${KNOWN_TO_PAGE}` : ""}`)
    .bind(ownerId, scope, ...(basis ? knownToPage(basis) : []))
    .run();
  if (deleted.meta.changes > 0) return true;
  const left = await d1
    .prepare("SELECT 1 AS found FROM planner_states WHERE owner_id = ? AND scope = ?")
    .bind(ownerId, scope)
    .first();
  return left === null;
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
