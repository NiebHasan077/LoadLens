import { getLoadLensRuntimeEnv } from "./runtime-env";

export type PlannerStateScope = "weekly" | "courses";

type PlannerStateRow = {
  schema_version: number;
  payload: string;
  updated_at: string;
};

// The planner_states table comes from the migrations in drizzle/, never from
// this code. Without them each call fails with "no such table", and the route
// logs how to apply them (db/storage-error.ts).
function plannerDatabase() {
  const d1 = getLoadLensRuntimeEnv()?.DB;
  if (!d1) throw new Error("LoadLens storage is unavailable.");
  return d1;
}

function stateKey(ownerId: string, scope: PlannerStateScope) {
  return `${ownerId}:${scope}`;
}

export async function readPlannerState(
  ownerId: string,
  scope: PlannerStateScope,
) {
  const d1 = plannerDatabase();
  return d1
    .prepare(
      "SELECT schema_version, payload, updated_at FROM planner_states WHERE scope = ? LIMIT 1",
    )
    .bind(stateKey(ownerId, scope))
    .first<PlannerStateRow>();
}

export async function writePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
  schemaVersion: number,
  payload: string,
) {
  const d1 = plannerDatabase();
  await d1
    .prepare(`
      INSERT INTO planner_states (scope, schema_version, payload, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)
      ON CONFLICT(scope) DO UPDATE SET
        schema_version = excluded.schema_version,
        payload = excluded.payload,
        updated_at = CURRENT_TIMESTAMP
    `)
    .bind(stateKey(ownerId, scope), schemaVersion, payload)
    .run();
  return readPlannerState(ownerId, scope);
}

export async function deletePlannerState(
  ownerId: string,
  scope: PlannerStateScope,
) {
  const d1 = plannerDatabase();
  await d1
    .prepare("DELETE FROM planner_states WHERE scope = ?")
    .bind(stateKey(ownerId, scope))
    .run();
}
