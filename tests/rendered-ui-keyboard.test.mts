import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { DAY_NAMES } from "../lib/loadlens/calendar-display.ts";
import { focusedName, openApp, waitUntilLoaded } from "./helpers/browser-app.ts";
import { at, event, FRIDAY, saved, task, THURSDAY, WEDNESDAY, week } from "./helpers/december-week.ts";
import { openSavedWeek } from "./helpers/saved-week.ts";

// These tests use the built app in Chromium with the keyboard alone, so run
// `pnpm build` first. No AI is involved.

/** Presses the keys one after the other, and says what has the focus after each. */
async function press(page: Page, ...keys: string[]) {
  const names: string[] = [];
  for (const key of keys) {
    await page.keyboard.press(key);
    names.push(await focusedName(page));
  }
  return names;
}

/** Whether nothing lies over what has the focus, such as a heading that stays in place. */
function isFocusInView(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement!;
    const { bottom, left, top, width } = element.getBoundingClientRect();
    return [top + 2, bottom - 2].every((y) => element.contains(document.elementFromPoint(left + width / 2, y)));
  });
}

/** How many times Tab stops in the week with this label. */
function stopsIn(page: Page, label: string) {
  return page.getByLabel(label, { exact: true }).evaluate((window) =>
    [...window.querySelectorAll<HTMLElement>("*")].filter((element) => element.tabIndex >= 0).length);
}

/** The rows of a heatmap, as a screen reader reads them out. It finds nothing beside them. */
async function rowsOf(page: Page, label: string) {
  const grid = page.getByRole("group", { name: label }).getByRole("grid");
  assert.equal(await grid.locator(":scope > :not([role=row], [aria-hidden=true])").count(), 0);
  assert.equal(await grid.locator("[role=row] > :not([role=gridcell], [aria-hidden=true])").count(), 0);
  return grid.getByRole("row").evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label")));
}

/** The names that more than one button of the page has, and an empty one for a button without a name. */
async function sharedButtonNames(page: Page) {
  const client = await page.context().newCDPSession(page);
  const { nodes } = await client.send("Accessibility.getFullAXTree");
  const names = nodes
    .filter(({ ignored, role }) => !ignored && role?.value === "button")
    .map(({ name }) => String(name?.value ?? ""));
  assert.ok(names.length > 20, "the page has no buttons");
  return [...new Set(names.filter((name, index) => name === "" || names.indexOf(name) !== index))];
}

test("each week is one stop of the Tab key, and the arrow keys move between its days and half hours", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    // The page glides to what gets the focus, unless the student asks for less motion.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const plan = page.getByRole("group", { name: "Proposed weekly plan" });
    assert.equal(await stopsIn(page, "Proposed weekly plan"), 1);
    await page.getByRole("button", { name: "Workload heatmap" }).focus();
    assert.deepEqual(await press(page, "Tab", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "ArrowLeft"), [
      "Add a flexible task on Monday at 8:00 AM",
      "Add a flexible task on Monday at 8:00 AM",
      "Commute to campus, Monday, 8:30 AM to 9:00 AM, fixed Personal item",
      "Data Structures, Monday, 9:00 AM to 10:15 AM, fixed University item",
      "Add a flexible task on Monday at 10:00 AM",
      "Data Structures, Monday, 9:00 AM to 10:15 AM, fixed University item",
      "Data Structures, Monday, 9:00 AM to 10:15 AM, fixed University item",
    ]);
    // A long item on the way does not change the time that the student is at.
    await plan.getByRole("button", { name: "Add a flexible task on Friday at 10:00 AM" }).focus();
    assert.deepEqual(await press(page, "ArrowLeft", "ArrowRight", "ArrowRight"), [
      "Database Systems exam, Thursday, 9:30 AM to 10:45 AM, fixed University item",
      "Add a flexible task on Friday at 10:00 AM",
      "Community volunteering, Saturday, 10:00 AM to 12:00 PM, fixed Personal item",
    ]);
    // Tab leaves the week, and comes back to where the student was.
    await page.keyboard.press("Tab");
    assert.equal(await plan.evaluate((element) => element.contains(document.activeElement)), false);
    assert.deepEqual(await press(page, "Shift+Tab"), [
      "Community volunteering, Saturday, 10:00 AM to 12:00 PM, fixed Personal item",
    ]);
    // Whatever the arrow keys reach is in view, below the headings that stay in place.
    for (const key of [...Array(26).fill("ArrowDown"), ...Array(34).fill("ArrowUp")]) {
      const [name] = await press(page, key);
      assert.ok(await isFocusInView(page), `after ${key}, something covers ${name}`);
    }

    await page.getByRole("button", { name: "Workload heatmap" }).click();
    const heatmap = "Weekly workload intensity by weekday and time";
    assert.equal(await stopsIn(page, heatmap), 1);
    const [first, below, beside] = await press(page, "Tab", "ArrowDown", "ArrowRight");
    assert.match(first, /^Mon 6:00 AM to 6:30 AM: intensity 0 of 255/);
    assert.match(below, /^Mon 6:30 AM to 7:00 AM: /);
    assert.match(beside, /^Tue 6:30 AM to 7:00 AM: /);
    assert.deepEqual(await rowsOf(page, heatmap), DAY_NAMES);

    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await waitUntilLoaded(page);
    assert.equal(await stopsIn(page, "Draft semester course schedule"), 1);
    await page.getByRole("group", { name: "Draft semester course schedule" })
      .getByRole("button", { name: "Add a task on Monday at 8:00 AM" }).focus();
    assert.deepEqual(await press(page, "ArrowDown", "ArrowDown", "ArrowRight"), [
      "Commute to campus, Monday, 8:15 AM to 8:45 AM, fixed commitment",
      "Add a task on Monday at 8:30 AM",
      "Add a task on Tuesday at 8:30 AM",
    ]);
    await page.getByTestId("course-heatmap-toggle").click();
    assert.equal(await stopsIn(page, "Draft semester workload heatmap"), 1);
    assert.deepEqual(await rowsOf(page, "Draft semester workload heatmap"), DAY_NAMES.slice(0, 5));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Enter in the week does what a click does, and the focus goes on from the same place", async () => {
  const app = await openApp({ now: "2026-12-22T15:07:00Z", start: "new" });
  try {
    const { page } = app;
    const deadline = (title: string) => ({
      id: title,
      title,
      deadlineAt: at(FRIDAY, "23:59"),
      source: { kind: "calendar" as const, label: "Canvas" },
      confirmationState: "estimate-needed" as const,
    });
    await openSavedWeek(app, {
      ...saved(week([task("Essay", 300)], [
        event("CHEM 101", at(WEDNESDAY, "09:00"), at(WEDNESDAY, "10:00")),
        event("Dentist", at(WEDNESDAY, "09:30"), at(WEDNESDAY, "10:30")),
        event("Gym", at(THURSDAY, "07:00"), at(THURSDAY, "08:00")),
      ])),
      drafts: [deadline("Problem set"), deadline("Lab report")],
    });
    const planner = page.getByTestId("weekly-planner");
    const dialog = page.getByRole("dialog");

    // An empty half hour opens a new task that can start then, and Escape goes back to it.
    await planner.getByRole("button", { name: "Add a flexible task on Thursday at 6:00 AM" }).focus();
    await page.keyboard.press("Enter");
    assert.equal(await dialog.getByLabel("Earliest start").inputValue(), "2026-12-24T06:00");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "Add a flexible task on Thursday at 6:00 AM");

    // What is deleted leaves the focus to what is there now.
    assert.deepEqual(await press(page, "ArrowDown", "ArrowDown"), [
      "Add a flexible task on Thursday at 6:30 AM",
      "Gym, Thursday, 7:00 AM to 8:00 AM, fixed Personal item",
    ]);
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Delete Gym" }).press("Enter");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "Add a flexible task on Thursday at 7:00 AM");
    assert.equal(await stopsIn(page, "Proposed weekly plan"), 1);

    // So does what goes away in the cards beside the week, to the card that it was in.
    await planner.getByRole("button", { name: "Confirm estimate and replan: Problem set" }).focus();
    await planner.locator(".estimate-card").first().getByLabel("Estimated hours").fill("2");
    await planner.getByRole("button", { name: "Confirm estimate and replan: Problem set" }).press("Enter");
    assert.equal(await focusedName(page), "Before planning");
    await planner.getByRole("button", { name: "Remove, I will not plan this: Lab report" }).press("Enter");
    assert.equal(await focusedName(page), "Before planning");
    await planner.getByRole("button", { name: "Edit Dentist" }).press("Enter");
    await dialog.getByRole("button", { name: "Delete Dentist" }).press("Enter");
    await dialog.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "What needs attention");

    // A button that has done its work stays where it is.
    await planner.getByRole("button", { name: "Choose this schedule" }).press("Enter");
    assert.equal(await focusedName(page), "✓ Chosen");
    assert.ok(await planner.getByRole("button", { name: "✓ Chosen" }).isDisabled());
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("every button of both planners has a name of its own", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    assert.deepEqual(await sharedButtonNames(page), []);
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await waitUntilLoaded(page);
    assert.deepEqual(await sharedButtonNames(page), []);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
