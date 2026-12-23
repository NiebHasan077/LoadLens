import assert from "node:assert/strict";
import test from "node:test";
import type { WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { PLANNER_STATE_SCHEMA_VERSION } from "../lib/loadlens/persistence.ts";
import type { PlannerWeek } from "../lib/loadlens/planner-week.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FixedEvent } from "../lib/loadlens/types.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { openApp, type OpenApp } from "./helpers/browser-app.ts";
import { demoWeekMovedTo } from "./helpers/moved-week.ts";

// These tests open saved weeks other than the demo's in the built app, so run
// `pnpm build` first. The browser's own time zone is Chicago throughout.

const STATE = "/api/planner-state?scope=weekly";

/** The demo week in another week and time zone as the planner saves it, with one more event. */
function savedWeek(week: PlannerWeek, extra: FixedEvent): WeeklyPlannerSnapshot {
  const { coreFixedEvents, tasks, drafts, settings, input } = demoWeekMovedTo(week);
  const events = [...coreFixedEvents, extra];
  return {
    settings,
    coreFixedEvents: events,
    routineExceptions: {},
    tasks,
    drafts,
    plan: buildPlan({ ...input, fixedEvents: withRoutines(events, {}, week) }),
    acceptedPlan: null,
    planSource: "deterministic",
    claudeExplanation: null,
    claudeQualityScore: null,
    claudeGenerationAttempts: null,
    workspaceView: "week",
  };
}

function saves(app: OpenApp) {
  return app.requests.filter((request) => request.method === "PUT" && request.path === STATE);
}

/** Saves the week as this browser's, as if it had been planned earlier, and opens it. */
async function openSavedWeek(app: OpenApp, state: WeeklyPlannerSnapshot) {
  // The planner saves once after it loads, which must not come after this save.
  while (saves(app).length === 0) await new Promise((resolve) => setTimeout(resolve, 25));
  await app.idle();
  const status = await app.page.evaluate(
    async ([path, body]) =>
      (await fetch(path, { method: "PUT", headers: { "content-type": "application/json" }, body })).status,
    [STATE, JSON.stringify({ schemaVersion: PLANNER_STATE_SCHEMA_VERSION, state })],
  );
  assert.equal(status, 200);
  await app.page.reload();
  await app.page.getByText("Changes saved").waitFor();
  await app.idle();
}

function lastSave(app: OpenApp) {
  return (JSON.parse(saves(app).at(-1)?.body ?? "{}") as { state: WeeklyPlannerSnapshot }).state;
}

test("a saved week shows its own dates and local times, across a clock change and in a browser elsewhere", async () => {
  // Clocks in New York fall back on Sunday, November 1, 2026.
  const week: PlannerWeek = { dates: weekDates("2026-10-26"), timeZone: "America/New_York" };
  const brunch: FixedEvent = {
    id: "brunch",
    title: "Brunch",
    startAt: "2026-11-01T10:00:00-05:00",
    endAt: "2026-11-01T11:00:00-05:00",
    category: "personal",
    location: "home",
    source: { kind: "manual", label: "Student entered" },
  };
  const app = await openApp();
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const dialog = page.getByRole("dialog");
    await openSavedWeek(app, savedWeek(week, brunch));

    // The heading, the columns and the time zone are the saved week's.
    assert.equal(await planner.locator(".eyebrow").first().textContent(), "October 26 – November 1 · America/New York");
    assert.deepEqual(await planner.locator(".day-heading strong").allTextContents(), ["26", "27", "28", "29", "30", "31", "1"]);
    assert.equal(await planner.locator(".corner-label").textContent(), "EDT/EST");
    const columns = planner.locator(".day-track");
    const on = (day: number, name: string) => columns.nth(day).getByRole("button", { name });
    await on(0, "Data Structures, 9:00 AM to 10:15 AM, fixed University item").waitFor();
    await on(6, "Brunch, 10:00 AM to 11:00 AM, fixed Personal item").waitFor();
    await on(6, "Dinner, 6:30 PM to 7:00 PM, fixed Personal item").waitFor();
    await planner.getByText("View an accessible schedule list").click();
    const listed = planner.getByRole("listitem").filter({ hasText: "Brunch" }).locator("time");
    assert.equal(await listed.textContent(), "Sun · 10:00 AM–11:00 AM");
    assert.match(await page.locator(".estimate-card .source-row").first().textContent() ?? "", /Due Wed · 9:00 AM/);

    // The task form starts in this week, from the button and from a free slot.
    await planner.getByRole("button", { name: "+ Add task" }).click();
    const fields = dialog.locator('input[type="datetime-local"]');
    const values = async () => [await fields.nth(0).inputValue(), await fields.nth(1).inputValue()];
    assert.deepEqual(await values(), ["2026-10-26T08:00", "2026-10-30T18:00"]);
    await dialog.getByRole("button", { name: "Close task form" }).click();
    await on(6, "Add a flexible task on Sunday at 2:00 PM").click();
    assert.deepEqual(await values(), ["2026-11-01T14:00", "2026-11-01T21:00"]);
    await dialog.getByLabel("Task name").fill("Read chapter");
    await dialog.getByRole("button", { name: "Confirm task and replan" }).click();
    await on(6, "Read chapter, 2:00 PM to 3:00 PM, should task").waitFor();

    // An evening event stays on its day, although it ends the next day in UTC.
    await on(6, "Brunch, 10:00 AM to 11:00 AM, fixed Personal item").click();
    assert.deepEqual(await values(), ["2026-11-01T10:00", "2026-11-01T11:00"]);
    await fields.nth(0).fill("2026-11-01T19:00");
    await fields.nth(1).fill("2026-11-01T20:30");
    await dialog.getByRole("button", { name: "Save" }).click();
    await on(6, "Brunch, 7:00 PM to 8:30 PM, fixed Personal item").waitFor();

    await page.locator(".estimate-card").first().getByRole("button", { name: "Confirm estimate and replan" }).click();
    await page.getByText("Changes saved").waitFor();
    await new Promise((resolve) => setTimeout(resolve, 500));
    await app.idle();
    const saved = lastSave(app);
    const instant = (value?: string) => (value ? new Date(value).toISOString() : undefined);
    assert.equal(saved.coreFixedEvents.find((event) => event.id === "brunch")?.startAt, "2026-11-02T00:00:00.000Z");
    assert.equal(instant(saved.tasks.find((task) => task.title === "Read chapter")?.earliestStartAt), "2026-11-01T19:00:00.000Z");
    assert.equal(instant(saved.tasks.find((task) => task.id === "canvas-hci-analysis")?.earliestStartAt), "2026-10-26T12:00:00.000Z");

    // The heatmap covers the same week.
    await page.getByTestId("heatmap-toggle").click();
    assert.equal(await planner.locator(".heatmap-week-grid .corner-label").textContent(), "EDT/EST");
    assert.deepEqual(await planner.locator(".heatmap-week-grid .day-heading strong").allTextContents(), ["26", "27", "28", "29", "30", "31", "1"]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
