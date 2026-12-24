import type { PlannerStateScope, Revision, SaveBasis } from "../lib/loadlens/persistence.ts";
import { loadLensDatabase } from "./runtime-env.ts";
import { storageFailure } from "./storage-error.ts";

type SavedPlan = {
  payload: string;
  revision: Revision;
  schemaVersion: number;
  updatedAt: string;
};

/** The route has checked by now whose plan the page has. */
type PageKnows = Omit<SaveBasis, "owner">;

// Whether a stored plan is one that the page behind a request knows of: the
// one it says it replaces, or an earlier save of its own. The second part is
// for a page that never heard back about that save. The same count passes too,
// since a browser may send a request again when its connection drops.
const KNOWN_TO_PAGE = "((saved_by = ? AND save_number = ?) OR (saved_by = ? AND save_number <= ?))";

function knownToPage({ replaces, revision }: PageKnows) {
  return [replaces?.page ?? null, replaces?.save ?? null, revision.page, revision.save];
}

/**
 * Reads a saved plan and marks it opened, which keeps it from the daily job
 * (db/unused-rows.ts).
 * The mark moves at most once a day, so most reads write nothing. A failed
 * mark is logged and the plan still opens: a failed load would leave the
 * student without their plan.
 */
export async function readPlannerState(
  ownerId: string,
  scope: PlannerStateScope,
): Promise<SavedPlan | null> {
  const d1 = loadLensDatabase();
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
  basis: PageKnows,
): Promise<boolean> {
  const d1 = loadLensDatabase();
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

/** The planners that an owner has a saved plan for, and when each last changed. */
export async function savedPlans(ownerId: string): Promise<Partial<Record<PlannerStateScope, string>>> {
  const { results } = await loadLensDatabase()
    .prepare("SELECT scope, updated_at FROM planner_states WHERE owner_id = ?")
    .bind(ownerId)
    .all<{ scope: PlannerStateScope; updated_at: string }>();
  return Object.fromEntries(results.map((row) => [row.scope, row.updated_at]));
}

/** Gives the saved plans of one owner to another, but none in place of a plan that this one has. */
export async function movePlans(from: string, to: string): Promise<void> {
  await loadLensDatabase()
    .prepare("UPDATE OR IGNORE planner_states SET owner_id = ? WHERE owner_id = ?")
    .bind(to, from)
    .run();
}

/** Gives a saved plan of one owner to another, in place of the plan that this one has. */
export async function replacePlan(from: string, to: string, scope: PlannerStateScope): Promise<void> {
  await loadLensDatabase()
    .prepare("UPDATE OR REPLACE planner_states SET owner_id = ? WHERE owner_id = ? AND scope = ?")
    .bind(to, from, scope)
    .run();
}

/**
 * Deletes a saved plan. Returns false, and keeps it, when `basis` is given and
 * the stored plan is not one that the page behind it knows of. A page whose
 * plan did not load gives none, because it knows of no plan.
 */
export async function deletePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
  basis: PageKnows | null,
): Promise<boolean> {
  const d1 = loadLensDatabase();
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
