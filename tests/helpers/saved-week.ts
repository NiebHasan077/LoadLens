// Saves a week as the browser's own, as if the student had planned it
// earlier, and opens it in the built app.

import assert from "node:assert/strict";
import type { Revision, WeeklyPlannerSnapshot } from "../../lib/loadlens/persistence.ts";
import { PLANNER_STATE_SCHEMA_VERSION } from "../../lib/loadlens/persistence.ts";
import type { PlannerWeek } from "../../lib/loadlens/planner-week.ts";
import { withRoutines } from "../../lib/loadlens/routines.ts";
import { buildPlan } from "../../lib/loadlens/scheduler.ts";
import type { FixedEvent, FlexibleTask } from "../../lib/loadlens/types.ts";
import { waitUntilLoaded, type OpenApp } from "./browser-app.ts";
import { demoWeekMovedTo } from "./moved-week.ts";

export const WEEKLY_STATE = "/api/planner-state?scope=weekly";

/**
 * The demo week moved to another week and time zone, as the planner saves it
 * when it is planned before it begins. `tasks` replaces the demo's tasks.
 */
export function savedWeek(
  week: PlannerWeek,
  { extraEvents = [], tasks }: { extraEvents?: FixedEvent[]; tasks?: FlexibleTask[] } = {},
): WeeklyPlannerSnapshot {
  const moved = demoWeekMovedTo(week);
  const coreFixedEvents = [...moved.coreFixedEvents, ...extraEvents];
  const plannedTasks = tasks ?? moved.tasks;
  return {
    settings: moved.settings,
    coreFixedEvents,
    routineExceptions: {},
    tasks: plannedTasks,
    drafts: moved.drafts,
    plan: buildPlan({
      ...moved.input,
      fixedEvents: withRoutines(coreFixedEvents, {}, week),
      tasks: plannedTasks,
    }),
    acceptedPlan: null,
    planSource: "deterministic",
    claudeExplanation: null,
    claudeQualityScore: null,
    claudeGenerationAttempts: null,
  };
}

/** What the server holds for this browser's week now. */
export function storedWeek(app: OpenApp) {
  return app.page.evaluate(
    async (path) => (await fetch(path)).json() as Promise<{
      revision: Revision | null;
      state: WeeklyPlannerSnapshot | null;
    }>,
    WEEKLY_STATE,
  );
}

/** Saves the week as another tab would and reloads the page, at `now` when that is given. */
export async function openSavedWeek(app: OpenApp, state: WeeklyPlannerSnapshot, now?: string) {
  // A save by the page that is open now must not come after this one.
  await app.idle();
  const { revision: replaces } = await storedWeek(app);
  const revision: Revision = { page: "another-tab", save: 1 };
  const status = await app.page.evaluate(
    async ([path, body]) =>
      (await fetch(path, { method: "PUT", headers: { "content-type": "application/json" }, body })).status,
    [WEEKLY_STATE, JSON.stringify({ schemaVersion: PLANNER_STATE_SCHEMA_VERSION, state, replaces, revision })],
  );
  assert.equal(status, 200);
  if (now) await app.setTime(now);
  await app.page.reload();
  await waitUntilLoaded(app.page);
  await app.idle();
}

/** The stored week, once the planner has saved its last change. */
export async function lastSavedWeek(app: OpenApp) {
  await app.idle();
  const { state } = await storedWeek(app);
  assert.ok(state, "no week is stored");
  return state;
}
