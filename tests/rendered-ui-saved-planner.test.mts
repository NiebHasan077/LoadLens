import assert from "node:assert/strict";
import test from "node:test";
import { openApp, type OpenApp } from "./helpers/browser-app.ts";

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
  const deadline = Date.now() + 10_000;
  const saved = () => stateRequests(app, "PUT")
    .slice(after)
    .some((request) => matches((JSON.parse(request.body) as { state: SavedWeek }).state));
  while (!saved()) {
    if (Date.now() > deadline) throw new Error("the planner never saved the change");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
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

    // Reset weekly data deletes it and reloads the sample week.
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await reloaded;
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    assert.equal(stateRequests(app, "DELETE").length, 1);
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
