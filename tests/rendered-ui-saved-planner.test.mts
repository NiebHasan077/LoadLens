import assert from "node:assert/strict";
import test from "node:test";
import { eventually, openApp, type OpenApp } from "./helpers/browser-app.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// This test clicks through the Weekly Planner of the built app in Chromium,
// so run `pnpm build` first. No AI is involved.

const STATE = "/api/planner-state?scope=weekly";

function stateRequests(app: OpenApp, method: string) {
  return app.requests.filter((request) => request.method === method && request.path === STATE);
}

type SavedWeek = {
  settings: { workRhythm: string };
  acceptedPlan: { id: string } | null;
  drafts: unknown[];
};

async function waitForSave(app: OpenApp, after: number, matches: (state: SavedWeek) => boolean) {
  // The planner saves 350 ms after the last change, and once after it loads,
  // so wait for a save after the first `after` ones that holds the change,
  // and for it to finish.
  const saved = () => stateRequests(app, "PUT")
    .slice(after)
    .some((request) => matches((JSON.parse(request.body) as { state: SavedWeek }).state));
  await eventually(saved, "the planner never saved the change");
  await app.idle();
}

const nightOwl = (state: SavedWeek) => state.settings.workRhythm === "night-owl";

test("the Weekly Planner saves a change, restores it after a reload, and Reset weekly data clears it", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const rhythm = page.getByLabel("Preferred work rhythm");
    const card = page.locator(".preference-card h2");
    await app.idle();
    assert.equal(await rhythm.inputValue(), "flexible");
    assert.equal(stateRequests(app, "GET").length, 1, "the planner loads its saved data once");

    // A change is saved without any button. Confirming a Canvas estimate
    // also moves it from the drafts into the tasks, and both replan the week.
    await rhythm.selectOption("night-owl");
    const estimates = page.locator(".estimate-card");
    const estimatesBefore = await estimates.count();
    assert.ok(estimatesBefore > 0, "the demo week has Canvas estimates to confirm");
    await estimates.first().getByRole("button", { name: "Confirm estimate and replan" }).click();
    await waitForSave(app, 0, (state) => nightOwl(state) && state.drafts.length === estimatesBefore - 1);
    await page.getByText("Changes saved").waitFor();

    // A reload brings it back. The save that follows every load must finish
    // before Reset below: a reset pressed while a save is pending can lose to
    // it, which is a known bug in docs/backlog.md.
    const savesBeforeReload = stateRequests(app, "PUT").length;
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await waitForSave(app, savesBeforeReload, nightOwl);
    assert.equal(await rhythm.inputValue(), "night-owl");
    assert.equal(await card.textContent(), "Night owl · evenings");
    assert.equal(await estimates.count(), estimatesBefore - 1);
    // The whole week comes back, its plan, tasks and drafts with it: the save
    // that follows the load holds exactly what was saved before the reload.
    const saves = stateRequests(app, "PUT").map((request) => (JSON.parse(request.body) as { state: unknown }).state);
    assert.deepEqual(saves[savesBeforeReload], saves[savesBeforeReload - 1]);

    // A change outside the saved week, such as the calendar view, saves nothing.
    const savesBeforeViewChange = stateRequests(app, "PUT").length;
    await page.getByTestId("heatmap-toggle").click();
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    await new Promise((resolve) => setTimeout(resolve, 800));
    await app.idle();
    assert.equal(stateRequests(app, "PUT").length, savesBeforeViewChange);

    // Reset weekly data deletes it, and the planner starts afresh.
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await reloaded;
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    assert.equal(stateRequests(app, "DELETE").length, 1);
    await page.getByRole("button", { name: "Load demo week" }).waitFor();
    assert.equal(await rhythm.inputValue(), "flexible");
    assert.equal(await card.textContent(), "Flexible · no strong preference");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Save schedule keeps the plan as the student's choice after a reload, and a replan offers a replacement", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const choice = page.locator(".accept-card");
    await app.idle();
    assert.equal(await choice.locator("h2").textContent(), "Save this schedule?");

    await choice.getByRole("button", { name: "Save schedule" }).click();
    assert.equal(await choice.locator("h2").textContent(), "Current schedule saved");
    const saved = choice.getByRole("button", { name: "✓ Saved" });
    assert.ok(await saved.isDisabled());
    await waitForSave(app, 0, (state) => state.acceptedPlan !== null);

    const savesBeforeReload = stateRequests(app, "PUT").length;
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await waitForSave(app, savesBeforeReload, (state) => state.acceptedPlan !== null);
    assert.equal(await choice.locator("h2").textContent(), "Current schedule saved");

    // A new plan does not replace the saved one until the student says so.
    await page.getByLabel("Preferred work rhythm").selectOption("night-owl");
    assert.equal(await choice.locator("h2").textContent(), "Save this replacement?");
    await choice.getByRole("button", { name: "Save replacement" }).waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a change that cannot be planned is not kept, so the saved week can still be planned", async () => {
  const app = await openApp({ now: "2026-12-21T06:30:00-06:00" });
  try {
    const { page } = app;
    // Every form refuses such a task, so the impossible deadline sits in a saved draft.
    const week = savedWeek({ dates: weekDates("2026-12-21"), timeZone: "America/Chicago" });
    const drafts = week.drafts.map((draft) => ({ ...draft, deadlineAt: "2026-12-20T12:00:00-06:00" }));
    await openSavedWeek(app, { ...week, drafts });
    await page.getByRole("button", { name: "Confirm estimate and replan" }).click();
    await eventually(() => app.errors.length > 0, "the task was planned after all");
    assert.match(app.errors.splice(0).join(), /has an invalid scheduling window/);

    // The next change is planned and saved without it, and the draft is still there.
    const savesBefore = stateRequests(app, "PUT").length;
    await page.getByLabel("Preferred work rhythm").selectOption("night-owl");
    await waitForSave(app, savesBefore, nightOwl);
    const saved = await lastSavedWeek(app);
    assert.deepEqual(saved.tasks, week.tasks);
    assert.deepEqual(saved.drafts, drafts);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("when its saved week fails to load, the Weekly Planner says so, saves nothing over it, and a reload brings it back", async () => {
  const database = withFailingPlanReads();
  const app = await openApp({ database });
  const restoreWarnings = quietServerWarnings();
  try {
    const { page } = app;
    const rhythm = page.getByLabel("Preferred work rhythm");
    await app.idle();
    await rhythm.selectOption("night-owl");
    await waitForSave(app, 0, nightOwl);

    // The saved week cannot be read on the next load, so the planner shows
    // the current week. Neither that nor a change made meanwhile is saved.
    const savesBefore = stateRequests(app, "PUT").length;
    database.failing.add("weekly");
    await page.reload();
    await page.getByText("Saved week did not load. Changes are not saved; reload to try again.").waitFor();
    assert.equal(await rhythm.inputValue(), "flexible");
    await rhythm.selectOption("early-bird");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await app.idle();
    assert.equal(stateRequests(app, "PUT").length, savesBefore, "the planner saved over the week that did not load");

    // Once the week loads again, it is the one the student saved.
    database.failing.delete("weekly");
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    assert.equal(await rhythm.inputValue(), "night-owl");
    assert.deepEqual(app.errors, []);
  } finally {
    restoreWarnings();
    await app.close();
  }
});

test("after its saved week fails to load, a Reset that fails too still says that changes are not saved", async () => {
  const database = withFailingPlanReads();
  const app = await openApp({ database });
  const restoreWarnings = quietServerWarnings();
  try {
    const { page } = app;
    await app.idle();
    database.failing.add("weekly");
    database.failingDeletes.add("weekly");
    await page.reload();
    const message = page.getByText("Saved week did not load. Changes are not saved; reload to try again.");
    await message.waitFor();
    // The week on screen is empty, but the saved one that did not load may
    // not be, so Reset asks before it deletes that.
    const questions: string[] = [];
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      void dialog.accept();
    });
    const deletesBefore = stateRequests(app, "DELETE").length;
    await page.getByRole("button", { name: "Reset weekly data", exact: true }).click();
    await eventually(
      () => stateRequests(app, "DELETE").length > deletesBefore,
      "Reset weekly data sent no request",
    );
    await app.idle();
    await message.waitFor();
    assert.equal(questions.length, 1);
    assert.deepEqual(app.errors, []);
  } finally {
    restoreWarnings();
    await app.close();
  }
});

