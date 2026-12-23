// Saves a week as the browser's own, as if the student had planned it
// earlier, and opens it in the built app.

import assert from "node:assert/strict";
import type { WeeklyPlannerSnapshot } from "../../lib/loadlens/persistence.ts";
import { PLANNER_STATE_SCHEMA_VERSION } from "../../lib/loadlens/persistence.ts";
import type { PlannerWeek } from "../../lib/loadlens/planner-week.ts";
import { withRoutines } from "../../lib/loadlens/routines.ts";
import { buildPlan } from "../../lib/loadlens/scheduler.ts";
import type { FixedEvent, FlexibleTask } from "../../lib/loadlens/types.ts";
import { eventually, type OpenApp } from "./browser-app.ts";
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
    workspaceView: "week",
  };
}

function saves(app: OpenApp) {
  return app.requests.filter((request) => request.method === "PUT" && request.path === WEEKLY_STATE);
}

/** Saves the week and reloads the page, at `now` when that is given. */
export async function openSavedWeek(app: OpenApp, state: WeeklyPlannerSnapshot, now?: string) {
  // The planner saves once after it loads, which must not come after this save.
  await eventually(() => saves(app).length > 0, "the planner never saved the week it opened with");
  await app.idle();
  const status = await app.page.evaluate(
    async ([path, body]) =>
      (await fetch(path, { method: "PUT", headers: { "content-type": "application/json" }, body })).status,
    [WEEKLY_STATE, JSON.stringify({ schemaVersion: PLANNER_STATE_SCHEMA_VERSION, state })],
  );
  assert.equal(status, 200);
  if (now) await app.setTime(now);
  await app.page.reload();
  // Each planner's view shows only its own save status.
  await app.page.getByText(state.workspaceView === "courses" ? "Draft saved" : "Changes saved").waitFor();
  await app.idle();
}

/** The week in the last save, once the planner has saved its last change. */
export async function lastSavedWeek(app: OpenApp) {
  await app.idle();
  return (JSON.parse(saves(app).at(-1)?.body ?? "{}") as { state: WeeklyPlannerSnapshot }).state;
}
