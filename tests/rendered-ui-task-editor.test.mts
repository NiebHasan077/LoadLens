import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./helpers/browser-app.ts";

// These tests click through the Weekly Planner of the built app in Chromium,
// so run `pnpm build` first. No AI is involved.

test("the task editor deletes only tasks the student entered, and the week is replanned without them", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const editor = page.getByRole("dialog");
    const groceries = page.getByRole("button", { name: /^Groceries, .* task$/ });
    const algorithms = page.getByRole("button", { name: /^Algorithms problem set, .* task$/ });
    assert.ok((await groceries.count()) > 0, "the demo week places the Groceries task");
    assert.ok((await algorithms.count()) > 0, "the demo week places the Canvas assignment");
    const placed = page
      .getByRole("region", { name: "Planning metrics" })
      .locator("article", { hasText: "Flexible work placed" })
      .locator("strong");
    const placedBefore = await placed.textContent();

    // A task imported from Canvas cannot be deleted in the editor.
    await algorithms.first().click();
    await editor.getByRole("button", { name: "Save task and replan" }).waitFor();
    assert.equal(await editor.getByRole("button", { name: /^Delete / }).count(), 0);
    await editor.getByRole("button", { name: "Cancel" }).click();
    await editor.waitFor({ state: "detached" });

    // A task the student entered can.
    await groceries.first().click();
    const remove = editor.getByRole("button", { name: "Delete Groceries" });
    await remove.waitFor();
    assert.equal((await remove.textContent())?.trim(), "Delete task");
    await remove.click();
    await editor.waitFor({ state: "detached" });

    // The week is planned again without it: none of its blocks stay on the
    // grid, the other tasks keep theirs, and the plan's own totals no longer
    // count it. The grid alone would hide the blocks of a task that is gone
    // even from a plan that was never rebuilt.
    await groceries.first().waitFor({ state: "detached" });
    assert.equal(await groceries.count(), 0);
    assert.ok((await algorithms.count()) > 0);
    const placedAfter = await placed.textContent();
    assert.notEqual(placedAfter, placedBefore, `flexible work placed stayed at ${placedBefore}`);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
