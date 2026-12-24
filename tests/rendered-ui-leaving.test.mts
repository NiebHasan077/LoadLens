import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { openApp, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import { storedWeek } from "./helpers/saved-week.ts";

// A student leaves a page of the built app in Chromium, or comes back to it, so
// run `pnpm build` first. The planners save 350 ms after a change, and these
// tests do not give them that time (P26).

const rhythmIn = (page: Page) => page.getByLabel("Preferred work rhythm");
const noticeIn = (page: Page, shown: "week" | "draft") =>
  page.getByRole("alert").filter({ hasText: `This ${shown} was changed in another tab or browser.` });
const saves = (app: OpenApp) => app.requests.filter(({ method }) => method === "PUT").length;

/** Covers the page with another tab or app, or brings it back into view. */
async function show(page: Page, visibility: "hidden" | "visible") {
  await page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visibility);
}

test("a change is kept however quickly the student reloads the page or goes to the other planner", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    await rhythmIn(page).selectOption("night-owl");
    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await rhythmIn(page).inputValue(), "night-owl");

    const goTo = (planner: string) => page.getByRole("button", { name: planner, exact: true }).click();
    const course = page.getByTestId("course-toggle-cs-2500-a");
    await goTo("Course planner");
    await waitUntilLoaded(page);
    assert.equal(await course.isChecked(), true);
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    await goTo("Weekly planner");
    await goTo("Course planner");
    await waitUntilLoaded(page);
    assert.equal(await course.isChecked(), false);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a page that comes back into view says at once that another one has saved, and otherwise nothing", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    await show(page, "hidden");
    await show(page, "visible");
    await app.idle();
    const savesBefore = saves(app);
    assert.equal(await noticeIn(page, "week").count(), 0);

    const other = await app.openTab();
    await show(page, "hidden");
    await rhythmIn(other).selectOption("night-owl");
    await app.idle();
    assert.equal(await noticeIn(page, "week").count(), 0);
    await show(page, "visible");
    await noticeIn(page, "week").waitFor();
    assert.equal(await rhythmIn(page).inputValue(), "flexible", "what is on screen stays until the student asks");
    await noticeIn(page, "week").getByRole("button", { name: "Load the newer week" }).click();
    await page.getByText("Changes saved").waitFor();
    assert.equal(await rhythmIn(page).inputValue(), "night-owl");
    assert.equal(saves(app), savesBefore + 1, "only the other tab has saved");

    // The course draft does the same, also when nothing is stored any more.
    for (const tab of [page, other]) {
      await tab.getByRole("button", { name: "Course planner", exact: true }).click();
      await waitUntilLoaded(tab);
    }
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    await app.idle();
    await show(other, "visible");
    await noticeIn(other, "draft").waitFor();
    await noticeIn(other, "draft").getByRole("button", { name: "Load the newer draft" }).click();
    await waitUntilLoaded(other);
    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Reset course draft" }).click();
    await app.idle();
    await show(other, "visible");
    await noticeIn(other, "draft").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a change that did not reach the server is sent again once the network is back", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    await page.context().setOffline(true);
    await rhythmIn(page).selectOption("night-owl");
    await page.getByText("Storage unavailable").waitFor();
    await page.context().setOffline(false);
    await page.getByText("Changes saved").waitFor();
    assert.equal((await storedWeek(app)).state?.settings.workRhythm, "night-owl");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a course draft that did not reach the server waits for the student in the closed planner", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await app.idle();
    const goTo = (planner: string) => page.getByRole("button", { name: planner, exact: true }).click();
    const course = page.getByTestId("course-toggle-cs-2500-a");
    await goTo("Course planner");
    await waitUntilLoaded(page);
    await page.context().setOffline(true);
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    for (const network of ["away", "back"]) {
      await goTo("Weekly planner");
      if (network === "back") await page.context().setOffline(false);
      await goTo("Course planner");
      await page.getByText(network === "back" ? "Draft saved" : "Storage unavailable").waitFor();
      assert.equal(await course.isChecked(), false, `with the network ${network}`);
    }
    await page.reload();
    await goTo("Course planner");
    await waitUntilLoaded(page);
    assert.equal(await course.isChecked(), false);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
