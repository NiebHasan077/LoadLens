import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { eventually, openApp, slowDown, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { createFakeD1, quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { GOOGLE_SETTINGS } from "./helpers/google.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek, storedWeek } from "./helpers/saved-week.ts";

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
  // The planner saves 350 ms after the last change, so wait for a save after
  // the first `after` ones that holds the change, and for it to finish.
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

    // A reload brings it back. The planner saves whatever differs from the
    // stored week, so when it saves nothing, all of the week came back, its
    // plan, tasks and drafts with it.
    const savesBeforeReload = stateRequests(app, "PUT").length;
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    assert.equal(stateRequests(app, "PUT").length, savesBeforeReload);
    assert.equal(await rhythm.inputValue(), "night-owl");
    assert.equal(await card.textContent(), "Night owl · evenings");
    assert.equal(await estimates.count(), estimatesBefore - 1);

    // A change outside the saved week, such as the calendar view, saves nothing either.
    await page.getByTestId("heatmap-toggle").click();
    await page.getByRole("button", { name: "Schedule", exact: true }).click();
    await app.idle();
    assert.equal(stateRequests(app, "PUT").length, savesBeforeReload);

    // Reset weekly data deletes it, and the planner starts afresh.
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await reloaded;
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    assert.equal(stateRequests(app, "DELETE").length, 1);
    await page.getByRole("button", { name: "Load demo week" }).waitFor();
    assert.equal(await rhythm.inputValue(), "flexible");
    assert.equal(await card.textContent(), "Flexible · any time");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the schedule that a student chose is still their choice after a reload, and a new plan only offers to replace it", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const choice = page.locator(".accept-card");
    await app.idle();
    assert.equal(await choice.locator("h2").textContent(), "Go with this schedule?");

    await choice.getByRole("button", { name: "Choose this schedule" }).click();
    assert.equal(await choice.locator("h2").textContent(), "You chose this schedule");
    assert.ok(await choice.getByRole("button", { name: "✓ Chosen" }).isDisabled());
    await waitForSave(app, 0, (state) => state.acceptedPlan !== null);

    await page.reload();
    await page.getByText("Changes saved").waitFor();
    assert.equal(await choice.locator("h2").textContent(), "You chose this schedule");

    // A new plan does not replace the chosen one until the student says so.
    await page.getByLabel("Preferred work rhythm").selectOption("night-owl");
    assert.equal(await choice.locator("h2").textContent(), "Go with this schedule instead?");
    await choice.getByRole("button", { name: "Choose this one instead" }).waitFor();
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

test("a saved week that this version cannot read counts as one that did not load, and stays until a Reset", async () => {
  const database = createFakeD1();
  const app = await openApp({ database });
  try {
    const { page } = app;
    const rhythm = page.getByLabel("Preferred work rhythm");
    await app.idle();
    await rhythm.selectOption("night-owl");
    await waitForSave(app, 0, nightOwl);
    const stored = () => database.sqlite.prepare("SELECT * FROM planner_states WHERE scope = 'weekly'").get();
    const unreadable = {
      "another version of LoadLens saved it": "UPDATE planner_states SET schema_version = 2",
      "it is no week": "UPDATE planner_states SET schema_version = 1, payload = '{\"tasks\":[]}'",
    };
    for (const [why, change] of Object.entries(unreadable)) {
      database.sqlite.exec(change);
      const before = stored();
      await page.reload();
      await page.getByText("Saved week did not load. Changes are not saved; reload to try again.").waitFor();
      await rhythm.selectOption("early-bird");
      await app.idle(1_000);
      assert.deepEqual(stored(), before, why);
    }

    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await page.getByText("Changes saved").waitFor();
    await rhythm.selectOption("night-owl");
    await app.idle();
    assert.equal((await lastSavedWeek(app)).settings.workRhythm, "night-owl");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

/** Every sentence on the page about saving, so that a new one has to be looked at here. */
async function onSaving(page: Page) {
  const text = await page.locator("body").innerText();
  return text.split(/\n+|(?<=[.?!])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => /\b(sav|stor|kept|keeps? (your|what|it|them))/i.test(sentence));
}

test("while nothing can be saved, neither planner says that something is", async () => {
  const database = withFailingPlanReads();
  const restoreEnvironment = withEnvironment(GOOGLE_SETTINGS);
  const app = await openApp({ database });
  const restoreWarnings = quietServerWarnings();
  try {
    const { page } = app;
    const goTo = (planner: string) => page.getByRole("button", { name: planner, exact: true }).click();
    // What the cards of the account and of the planner's copy say.
    const cardsOf = (plan: string) => [
      "Keep your planners in an account",
      "LoadLens is not saving your changes here at the moment.",
      "Sign in, and what it has saved for this browser moves to your account.",
      "LoadLens stores the ID of your Google account.",
      `Keep your ${plan} in a file`,
      "LoadLens is not saving your changes here at the moment.",
      "A copy in a file keeps what you see.",
      "Save a copy",
    ];
    await app.idle();
    await goTo("Course planner");
    await waitUntilLoaded(page);
    await goTo("Weekly planner");
    await waitUntilLoaded(page);

    // The connection is gone.
    await page.context().setOffline(true);
    await page.getByRole("button", { name: "Choose this schedule" }).click();
    await page.getByText("Storage unavailable").waitFor();
    assert.deepEqual(await onSaving(page), ["Storage unavailable", ...cardsOf("week")]);
    await page.context().setOffline(false);
    await page.getByText("Changes saved").waitFor();

    await goTo("Course planner");
    await waitUntilLoaded(page);
    await page.context().setOffline(true);
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    await page.getByText("Storage unavailable").waitFor();
    assert.deepEqual(await onSaving(page), ["Storage unavailable", ...cardsOf("course draft")]);
    await page.context().setOffline(false);
    await page.getByText("Draft saved").waitFor();

    // Another tab has saved something newer.
    const other = await app.openTab();
    await other.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    await app.idle();
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    await page.getByText("Changes not saved").waitFor();
    assert.deepEqual(await onSaving(page), ["Changes here are not saved.", "Changes not saved", ...cardsOf("course draft")]);
    await other.close();

    // What is saved does not load.
    for (const scope of ["weekly", "courses"]) database.failing.add(scope);
    await page.reload();
    const didNotLoad = (plan: string) => [`Saved ${plan} did not load.`, "Changes are not saved; reload to try again."];
    await page.getByText("Saved draft did not load.").waitFor();
    assert.deepEqual(await onSaving(page), [...didNotLoad("draft"), ...cardsOf("course draft")]);

    // What is stored may be more than the sample on screen, so the reset of the draft asks as well.
    const asked: string[] = [];
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void dialog.dismiss();
    });
    await page.getByRole("button", { name: "Reset course draft" }).click();
    await app.idle();
    assert.deepEqual(asked, ["Delete your saved course draft and start again? This cannot be undone."]);
    await page.getByText("Saved draft did not load.").waitFor();
    await goTo("Weekly planner");
    await page.getByText("Saved week did not load.").waitFor();
    assert.deepEqual(await onSaving(page), [...didNotLoad("week"), ...cardsOf("week")]);
    assert.deepEqual(app.errors, []);
  } finally {
    restoreWarnings();
    await app.close();
    restoreEnvironment();
  }
});

// Every tab holds its own copy of the week, so one that was left open must not
// put its old copy over what another tab has saved since (P16).

const rhythmIn = (page: Page) => page.getByLabel("Preferred work rhythm");
const outdatedIn = (page: Page) =>
  page.getByRole("alert").filter({ hasText: "This week was changed in another tab or browser. Changes here are not saved." });
const loadNewerIn = (page: Page) => outdatedIn(page).getByRole("button", { name: "Load the newer week" });

test("a tab left open cannot save over a newer week: it says so, and loads the newer one when asked", async () => {
  const app = await openApp();
  try {
    await app.idle();
    const first = app.page;
    const second = await app.openTab();
    const estimates = second.locator(".estimate-card");
    const estimatesBefore = await estimates.count();
    await rhythmIn(first).selectOption("night-owl");
    await waitForSave(app, 0, nightOwl);

    // The second tab still shows the week as it was, and the student changes that.
    assert.equal(await rhythmIn(second).inputValue(), "flexible");
    await rhythmIn(second).selectOption("early-bird");
    await outdatedIn(second).waitFor();
    assert.equal((await storedWeek(app)).state?.settings.workRhythm, "night-owl");

    // It saves nothing more, and offers the newer week in place of a reset.
    const savesBefore = stateRequests(app, "PUT").length;
    await estimates.first().getByRole("button", { name: "Confirm estimate and replan" }).click();
    await app.idle();
    assert.equal(stateRequests(app, "PUT").length, savesBefore);
    assert.equal(await second.getByText("Changes not saved").count(), 1);
    assert.equal(await second.getByRole("button", { name: "Reset weekly data" }).count(), 0);
    // The notice stays in view wherever the change was made.
    await second.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const notice = await outdatedIn(second).boundingBox();
    assert.ok(notice && notice.y > 0 && notice.y + notice.height < 900, "the notice is out of view");
    await loadNewerIn(second).click();
    await second.getByText("Changes saved").waitFor();
    assert.equal(await rhythmIn(second).inputValue(), "night-owl");
    assert.equal(await estimates.count(), estimatesBefore);

    // Now that it shows the newer week it can save, and the first tab is the old one.
    await rhythmIn(second).selectOption("early-bird");
    await waitForSave(app, savesBefore, (state) => state.settings.workRhythm === "early-bird");
    assert.equal(await second.getByText("Changes saved").count(), 1);
    await rhythmIn(first).selectOption("flexible");
    await outdatedIn(first).waitFor();
    assert.equal((await storedWeek(app)).state?.settings.workRhythm, "early-bird");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("tabs that only look store nothing, so they never stop another tab from saving", async () => {
  const app = await openApp({ start: "new" });
  try {
    const { page } = app;
    const other = await app.openTab();
    await app.idle();
    assert.equal(stateRequests(app, "PUT").length, 0, "a week that nobody has changed was saved");
    await page.getByRole("button", { name: "Load demo week" }).click();
    await waitForSave(app, 0, () => true);

    // The other tab looks at that week, and then at the Course Planner.
    await other.reload();
    await waitUntilLoaded(other);
    await other.getByRole("button", { name: "Course planner", exact: true }).click();
    await other.getByText("Draft saved").waitFor();
    await app.idle();
    await rhythmIn(page).selectOption("night-owl");
    await waitForSave(app, 1, nightOwl);
    await page.getByText("Changes saved").waitFor();
    assert.equal(app.requests.filter((request) => request.method === "PUT").length, 2);

    // Each tab keeps its own planner, and a new one opens on the last one shown.
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await other.reload();
    await other.getByText("Draft saved").waitFor();
    const third = await app.openTab();
    assert.equal(await third.getByText("Draft saved").count(), 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a new visitor who goes to the Course Planner while the week loads is one owner, whose changes are saved", async () => {
  const app = await openApp({ start: "new" });
  try {
    const { page } = app;
    await app.idle();
    await page.context().clearCookies();
    await slowDown(page, 300);
    const weekLoads = page.waitForRequest((request) => request.url().endsWith(STATE));
    await page.reload({ waitUntil: "commit" });
    await weekLoads;
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await waitUntilLoaded(page);
    await page.getByRole("button", { name: "Weekly planner", exact: true }).click();
    await page.getByLabel("Preferred work rhythm").selectOption("night-owl");
    await app.idle(1_000);
    assert.equal(await outdatedIn(page).count(), 0);
    assert.equal((await storedWeek(app)).state?.settings.workRhythm, "night-owl");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("in a browser that keeps no cookies, the page says that nothing is saved, and not that something newer is", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    await page.context().clearCookies();
    await page.getByLabel("Preferred work rhythm").selectOption("night-owl");
    await page.getByText("Storage unavailable").waitFor();
    assert.equal(await outdatedIn(page).count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the Course Planner shows nothing to change before the saved draft has loaded", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    await slowDown(page, 500);
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await page.getByText("Loading saved draft…").waitFor();
    const planner = page.getByTestId("course-planner");
    await planner.getByRole("heading", { name: "Build a semester that fits your life." }).waitFor();
    assert.deepEqual(await planner.locator("button, input, select, textarea").count(), 0);
    await waitUntilLoaded(page);
    assert.equal(await page.getByTestId("course-toggle-cs-2500-a").isChecked(), true);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a tab that never heard back about a save goes on saving", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    const path = `**${STATE}`;
    await page.route(path, async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      // The save arrives, and the connection drops before the answer does.
      await route.fetch();
      await route.abort();
    });
    await rhythmIn(page).selectOption("night-owl");
    await page.getByText("Storage unavailable").waitFor();
    assert.equal((await storedWeek(app)).state?.settings.workRhythm, "night-owl");

    await page.unroute(path);
    await rhythmIn(page).selectOption("early-bird");
    await page.getByText("Changes saved").waitFor();
    assert.equal((await storedWeek(app)).state?.settings.workRhythm, "early-bird");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Reset weekly data pressed right after a change deletes the week for good", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    // The answer to the reset is slow, so a save that still came would come after the reset.
    await page.route(`**${STATE}`, async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 800));
      await route.fulfill({ response });
    });
    await rhythmIn(page).selectOption("night-owl");
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await reloaded;
    await page.getByRole("button", { name: "Load demo week" }).waitFor();
    await app.idle();
    assert.deepEqual(await storedWeek(app).then(({ revision, state }) => [revision, state]), [null, null]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a tab left open on an empty week cannot reset the week that another tab has planned since", async () => {
  const app = await openApp({ start: "new" });
  try {
    const other = await app.openTab();
    await app.page.getByRole("button", { name: "Load demo week" }).click();
    await waitForSave(app, 0, () => true);
    const { state } = await storedWeek(app);

    // To this tab there is nothing to lose, so it does not ask first.
    await other.getByRole("button", { name: "Reset weekly data" }).click();
    await outdatedIn(other).waitFor();
    assert.deepEqual((await storedWeek(app)).state, state);
    await loadNewerIn(other).click();
    await other.getByText("Changes saved").waitFor();
    assert.equal(await other.getByRole("button", { name: "Load demo week" }).count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
