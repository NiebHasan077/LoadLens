import assert from "node:assert/strict";
import test from "node:test";
import type { Locator, Page } from "playwright";
import { openApp } from "./helpers/browser-app.ts";

// These tests work the dialogs of both planners with the keyboard in the
// built app, so run `pnpm build` first. No AI is involved.

/** Whether the element with the keyboard focus is the locator's or inside it. */
function hasFocus(locator: Locator) {
  return locator.evaluate((element) => element.contains(document.activeElement));
}

/** Presses Tab often enough to pass every field of the dialog, and fails when the page behind gets the focus. */
async function tabStaysIn(page: Page, dialog: Locator) {
  const stops = await dialog.locator("button, input, select, textarea").count();
  assert.ok(stops > 1);
  for (const key of ["Tab", "Shift+Tab"]) {
    let inside = 0;
    for (let press = 0; press < stops + 3; press += 1) {
      await page.keyboard.press(key);
      const where = await dialog.evaluate((element) => {
        const active = document.activeElement;
        // Between two rounds the browser may hold the focus itself.
        if (!active || active === document.body) return "browser";
        return element.contains(active) ? "dialog" : active.outerHTML.slice(0, 90);
      });
      assert.ok(where === "dialog" || where === "browser", `${key} moved the focus to ${where}`);
      if (where === "dialog") inside += 1;
    }
    assert.ok(inside > 1, `${key} never reached the dialog's fields`);
  }
}

test("a dialog of the Weekly Planner holds the keyboard focus and gives it back when it closes", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const dialog = page.getByRole("dialog");

    // A form that starts empty begins in its first field.
    const addTask = planner.getByRole("button", { name: "+ Add task" });
    await addTask.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    assert.ok(await hasFocus(dialog.locator("textarea, input").first()), "the form does not start in its first field");
    await tabStaysIn(page, dialog);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await hasFocus(addTask), "the focus did not go back to + Add task");

    // An editor begins at its heading, so a phone does not open its keyboard.
    const block = planner.locator(".calendar-block.fixed").first();
    await block.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    assert.ok(await hasFocus(dialog), "the focus stayed on the page behind the editor");
    assert.equal(await dialog.locator("input:focus, select:focus").count(), 0);
    await tabStaysIn(page, dialog);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.ok(await hasFocus(block), "the focus did not go back to the event");

    // A press beside the dialog closes it, and one inside does not.
    await block.click();
    await dialog.getByRole("heading").click();
    assert.equal(await dialog.count(), 1);
    await page.mouse.click(5, 300);
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a dialog of the Course Planner holds the keyboard focus and gives it back when it closes", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await page.getByRole("button", { name: "Course planner" }).click();
    const planner = page.getByTestId("course-planner");
    const dialog = page.getByRole("dialog");

    const course = planner.locator(".course-block.selected").first();
    await course.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    assert.ok(await hasFocus(dialog), "the focus stayed on the page behind the course");
    await tabStaysIn(page, dialog);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await hasFocus(course), "the focus did not go back to the course");

    const add = planner.getByRole("button", { name: "+ Add weekly task" });
    await add.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    assert.ok(await hasFocus(dialog.getByLabel("Task name")), "the form does not start in its first field");
    await tabStaysIn(page, dialog);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.ok(await hasFocus(add), "the focus did not go back to + Add weekly task");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
