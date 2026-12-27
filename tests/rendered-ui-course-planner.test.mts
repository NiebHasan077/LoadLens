import assert from "node:assert/strict";
import test from "node:test";
import type { Locator } from "playwright";
import { eventually, focusedName, openApp, type OpenApp } from "./helpers/browser-app.ts";
import { quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";

// These tests click through the Course Planner of the built app in Chromium,
// so run `pnpm build` first. The AI model is a stub.

const STATE = "/api/planner-state?scope=courses";

type SavedDraft = { selectedIds: string[]; commitments: Array<{ title: string }> };

function draftSaves(app: OpenApp) {
  return app.requests
    .filter((request) => request.method === "PUT" && request.path === STATE)
    .map((request) => (JSON.parse(request.body) as { state: SavedDraft }).state);
}

async function waitForDraftSave(app: OpenApp, after: number, matches: (draft: SavedDraft) => boolean) {
  // The draft is saved 350 ms after the last change.
  await eventually(
    () => draftSaves(app).slice(after).some(matches),
    "the Course Planner never saved the change",
  );
  await app.idle();
}

async function openCoursePlanner(app: OpenApp) {
  await app.page.getByRole("button", { name: "Course planner", exact: true }).click();
  const planner = app.page.getByTestId("course-planner");
  await planner.getByText("Draft saved").waitFor();
  await app.idle();
  return planner;
}

function courseOption(planner: Locator, code: string) {
  return planner.locator("label.course-option").filter({ hasText: code });
}

function blocksOf(planner: Locator, title: string) {
  return planner.getByRole("button", { name: new RegExp(`^${title}, .* fixed commitment$`) });
}

const hasClub = (draft: SavedDraft) => draft.commitments.some((item) => item.title === "Club meeting");
const withoutDataStructures = (draft: SavedDraft) => !draft.selectedIds.includes("cs-2500-a");

test("the Course Planner saves its draft, restores it after a reload, and Reset course draft clears it", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    let planner = await openCoursePlanner(app);
    const dataStructures = planner.getByTestId("course-toggle-cs-2500-a");
    const club = planner.getByRole("button", { name: "Remove Club meeting" });
    assert.ok(await dataStructures.isChecked());
    const selectedBefore = await planner.locator(".count-badge").textContent();

    // Drop a course and add a weekly task from the quick-start list.
    await courseOption(planner, "CS 2500").click();
    assert.equal(await dataStructures.isChecked(), false);
    assert.notEqual(await planner.locator(".count-badge").textContent(), selectedBefore);
    await planner.getByRole("button", { name: /^Club meeting/ }).click();
    const editor = planner.getByRole("dialog", { name: "Add task to your draft week" });
    await editor.getByRole("button", { name: "Add task" }).click();
    await editor.waitFor({ state: "detached" });
    await club.waitFor();
    await waitForDraftSave(app, 0, (draft) => hasClub(draft) && withoutDataStructures(draft));

    // The app reopens on the Course Planner with the same draft. It would save
    // whatever differs from the stored one, so all of the draft came back.
    const savesBeforeReload = draftSaves(app).length;
    await page.reload();
    planner = page.getByTestId("course-planner");
    await planner.getByText("Draft saved").waitFor();
    await app.idle();
    assert.equal(draftSaves(app).length, savesBeforeReload);
    assert.equal(await dataStructures.isChecked(), false);
    await club.waitFor();

    // Changing the view saves nothing, since the draft did not change.
    await planner.getByTestId("course-heatmap-toggle").click();
    await planner.getByRole("button", { name: "Schedule", exact: true }).click();
    await app.idle();
    assert.equal(draftSaves(app).length, savesBeforeReload);

    // Reset course draft asks first. Then it deletes the draft and reloads the sample.
    const reset = planner.getByRole("button", { name: "Reset course draft" });
    const resets = () => app.requests.filter((request) => request.method === "DELETE" && request.path === STATE).length;
    const asked: string[] = [];
    let agrees = false;
    page.on("dialog", (dialog) => {
      asked.push(dialog.message());
      void (agrees ? dialog.accept() : dialog.dismiss());
    });
    const pressReset = async () => {
      const reloaded = page.waitForEvent("load");
      await reset.click();
      await reloaded;
      await planner.getByText("Draft saved").waitFor();
      await app.idle();
    };
    await reset.click();
    await app.idle();
    assert.equal(resets(), 0);
    await club.waitFor();
    agrees = true;
    await pressReset();
    assert.equal(resets(), 1);
    assert.ok(await dataStructures.isChecked());
    assert.equal(await club.count(), 0);
    assert.deepEqual(asked, Array(2).fill("Delete your saved course draft and start again? This cannot be undone."));

    // Nothing is lost with the sample.
    await pressReset();
    assert.equal(asked.length, 2);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the Course Planner edits and removes weekly tasks, and opens the Coach on a course", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const planner = await openCoursePlanner(app);

    // A sample commitment opens in the editor and keeps the new name.
    await blocksOf(planner, "TA office hours").first().click();
    const editor = planner.getByRole("dialog", { name: "View or edit task" });
    await editor.getByLabel("Task name").fill("TA hours");
    await editor.getByRole("button", { name: "Save changes" }).click();
    await editor.waitFor({ state: "detached" });
    await blocksOf(planner, "TA hours").first().waitFor();
    assert.equal(await blocksOf(planner, "TA office hours").count(), 0);

    // A task the student added can be removed from its chip.
    await planner.getByRole("button", { name: /^Club meeting/ }).click();
    await planner.getByRole("dialog", { name: "Add task to your draft week" }).getByRole("button", { name: "Add task" }).click();
    const club = planner.getByRole("button", { name: "Remove Club meeting" });
    await club.click();
    await club.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "Draft weekly schedule");
    assert.equal(await blocksOf(planner, "Club meeting").count(), 0);

    // A course meeting opens its details, and Ask LoadLens about this hands
    // the course to the Coach.
    await planner.getByRole("button", { name: /^CS 2500 Data Structures, / }).first().click();
    const details = planner.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Ask LoadLens about this" }) });
    await details.getByRole("button", { name: "Ask LoadLens about this" }).click();
    await details.waitFor({ state: "detached" });
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    await drawer.getByLabel("Discussing CS 2500 Data Structures", { exact: true }).waitFor();
    await drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await drawer.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.closest("[data-testid='course-planner']") !== null
      && document.activeElement?.classList.contains("coach-open-button"));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

const RENAME = "Rename TA office hours to TA hours.";

test("a Coach change to the course draft applies only on Apply, and Undo puts it back", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch((call) =>
    claudeReply(
      JSON.stringify(call.body).includes(RENAME)
        ? {
            type: "change_proposal",
            message: "Rename the TA office hours.",
            citedFactIds: [],
            citedItemIds: [],
            operation: "update",
            itemKind: "weekly-commitment",
            targetId: "ta-hours",
            changes: [{ field: "title", value: "TA hours" }],
          }
        : {
            type: "clarification",
            message: "Which commitment should change?",
            citedFactIds: [],
            citedItemIds: [],
            operation: "none",
            itemKind: "none",
            targetId: "none",
            changes: [],
          },
    ),
  );
  const app = await openApp();
  try {
    const { page } = app;
    const planner = await openCoursePlanner(app);
    await planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    const composer = drawer.getByRole("textbox", { name: "Message LoadLens Coach" });
    await composer.fill(RENAME);
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    const actions = page.getByRole("group", { name: "Proposal actions" });
    await actions.waitFor();
    assert.ok((await blocksOf(planner, "TA office hours").count()) > 0);
    assert.equal(await blocksOf(planner, "TA hours").count(), 0);

    await actions.getByRole("button", { name: "Apply", exact: true }).click();
    await actions.waitFor({ state: "detached" });
    await blocksOf(planner, "TA hours").first().waitFor({ state: "attached" });
    assert.equal(await blocksOf(planner, "TA office hours").count(), 0);
    await drawer.getByText("TA office hours was updated. LoadLens recalculated the course draft.", { exact: true }).waitFor();

    await drawer.getByRole("button", { name: "↶ Undo last change" }).click();
    await blocksOf(planner, "TA office hours").first().waitFor({ state: "attached" });
    assert.equal(await blocksOf(planner, "TA hours").count(), 0);

    // A change can be undone until the draft changes for any other reason;
    // after that, an undo would put back a stale draft.
    await composer.fill(RENAME);
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    await actions.getByRole("button", { name: "Apply", exact: true }).click();
    await actions.waitFor({ state: "detached" });
    const undo = drawer.getByRole("button", { name: "↶ Undo last change" });
    await undo.waitFor();
    await drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await drawer.waitFor({ state: "detached" });
    await courseOption(planner, "CS 2500").click();
    await planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
    await composer.waitFor();
    assert.equal(await undo.count(), 0);
    assert.equal(fetchStub.calls.length, 2);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("when its saved draft fails to load, the Course Planner says so, saves nothing over it, and a reload brings it back", async () => {
  const database = withFailingPlanReads();
  const app = await openApp({ database });
  const restoreWarnings = quietServerWarnings();
  try {
    const { page } = app;
    let planner = await openCoursePlanner(app);
    const dataStructures = planner.getByTestId("course-toggle-cs-2500-a");
    await courseOption(planner, "CS 2500").click();
    await waitForDraftSave(app, 0, withoutDataStructures);

    // The app reopens on the Course Planner, whose draft cannot be read.
    const savesBefore = draftSaves(app).length;
    database.failing.add("courses");
    await page.reload();
    planner = page.getByTestId("course-planner");
    await planner.getByText("Saved draft did not load. Changes are not saved; reload to try again.").waitFor();
    assert.ok(await dataStructures.isChecked(), "the planner shows the sample draft");
    // Unlike the saved draft, this drops CS 5200, so a save would show below.
    await courseOption(planner, "CS 5200").click();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await app.idle();
    assert.equal(draftSaves(app).length, savesBefore, "the planner saved over the draft that did not load");

    database.failing.delete("courses");
    await page.reload();
    planner = page.getByTestId("course-planner");
    await planner.getByText("Draft saved").waitFor();
    await app.idle();
    assert.equal(await dataStructures.isChecked(), false, "the saved draft did not come back");
    assert.ok(await planner.getByTestId("course-toggle-cs-5200-a").isChecked(), "a change made while the draft could not load was kept");
    assert.deepEqual(app.errors, []);
  } finally {
    restoreWarnings();
    await app.close();
  }
});

test("a tab left open cannot save over a newer course draft: it says so, and loads the newer one when asked", async () => {
  const app = await openApp();
  try {
    const first = await openCoursePlanner(app);
    const secondTab = await app.openTab();
    const second = secondTab.getByTestId("course-planner");
    await courseOption(first, "CS 2500").click();
    await waitForDraftSave(app, 0, withoutDataStructures);

    // The second tab still has the course, and the student adds a weekly task there.
    const dataStructures = second.getByTestId("course-toggle-cs-2500-a");
    assert.ok(await dataStructures.isChecked());
    await second.getByRole("button", { name: /^Club meeting/ }).click();
    await second.getByRole("dialog").getByRole("button", { name: "Add task" }).click();
    const notice = second.getByRole("alert").filter({ hasText: "This draft was changed in another tab or browser. Changes here are not saved." });
    await notice.waitFor();
    await second.getByText("Changes not saved").waitFor();
    assert.equal(await second.getByText("are kept after refresh").count(), 0);
    assert.equal(await second.getByRole("button", { name: "Reset course draft" }).count(), 0);

    await notice.getByRole("button", { name: "Load the newer draft" }).click();
    await second.getByText("Draft saved").waitFor();
    assert.equal(await dataStructures.isChecked(), false);
    assert.equal(await second.getByRole("button", { name: "Remove Club meeting" }).count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
