import assert from "node:assert/strict";
import test from "node:test";
import type { Locator, Page } from "playwright";
import { plannerFile } from "../lib/loadlens/planner-file.ts";
import { openApp, waitUntilLoaded } from "./helpers/browser-app.ts";
import { icsFile, importScreen, SURVEY } from "./helpers/calendar-import.ts";
import { at, DECEMBER_WEEK, MONDAY } from "./helpers/december-week.ts";
import { lastSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests take a student without any data through the guide of the built
// app in Chromium, so run `pnpm build` first. No AI is involved.

const NOW = at(MONDAY, "09:00");
const isFocused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);

function guideOf(page: Page) {
  const card = page.getByRole("region", { name: /^(Set up your week in four steps|Your week is set up)$/ });
  const button = (name: string) => card.getByRole("button", { name, exact: true });
  return {
    button,
    card,
    title: card.getByRole("heading", { level: 2 }),
    weekTitle: page.getByRole("heading", { level: 1 }),
    marks: () => card.locator("li > .section-kicker").allTextContents(),
    /** The one step whose button stands out. */
    next: () => card.locator("li.next h3").allTextContents(),
    rhythm: (name: RegExp) => card.getByRole("radio", { name }),
    async addEvent(title: string, type = "class") {
      await button("Add a class or shift").click();
      const form = page.getByRole("dialog", { name: "Add events and replan" });
      await form.getByLabel("Title").fill(title);
      await form.getByLabel("Event type").selectOption(type);
      for (const day of [/^Mon/, /^Wed/]) await form.getByRole("checkbox", { name: day }).check();
      await form.getByLabel("Starts").fill("10:00");
      await form.getByLabel("Ends").fill("10:50");
      await form.getByRole("button", { name: "Add and replan" }).click();
      await form.waitFor({ state: "detached" });
    },
  };
}

test("an empty week opens with a guide, whose steps tick as the student takes them", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const calendar = importScreen(app);
    const guide = guideOf(page);
    await guide.card.getByText("Your week is empty").waitFor();
    assert.deepEqual(await guide.marks(), ["Step 1", "Step 2", "Step 3", "Step 4"]);
    assert.deepEqual(await guide.next(), ["Bring in your calendar"]);
    // An empty week has nothing else to show, not even a verdict.
    assert.equal(await guide.button("Close guide").count(), 0);
    const status = page.locator(".status-panel");
    await status.getByText("Not known yet").waitFor();
    assert.equal(await page.getByTestId("weekly-contextual-coach-card").count(), 0);

    // This calendar holds a deadline and no classes. The focus comes back to the guide.
    await guide.button("Import your calendar").click();
    await calendar.file.setInputFiles(icsFile(SURVEY));
    await calendar.add.click();
    await calendar.dialog.waitFor({ state: "detached" });
    assert.deepEqual(await guide.marks(), ["✓ Step 1 done", "Step 2", "Step 3", "Step 4"]);
    assert.deepEqual(await guide.next(), ["Add missing classes and shifts"]);
    assert.ok(await isFocused(guide.button("Import your calendar")));
    // The demo week would take the place of the student's own.
    assert.equal(await guide.button("Load demo week").count(), 0);
    const waits = "1 deadline this week waits for your estimate. LoadLens can answer once it knows how long it takes.";
    assert.deepEqual(await status.locator("strong, p").allTextContents(), ["Not known yet", waits]);

    await guide.addEvent("CHEM 101");
    assert.ok(await isFocused(guide.button("Add a class or shift")));
    // Nor does the card take on the color of an answer.
    assert.deepEqual(await status.locator("strong, p").allTextContents(), ["Not known yet", waits]);
    assert.equal((await status.getAttribute("class"))?.trim(), "status-panel");
    assert.deepEqual(await guide.next(), ["Choose when you like to work"]);

    // Every week starts as flexible, so no answer is marked until the student gives one, and that one counts too.
    assert.equal(await guide.card.getByRole("radio", { checked: true }).count(), 0);
    const before = await lastSavedWeek(app);
    await guide.rhythm(/^Flexible/).check();
    assert.deepEqual(await guide.marks(), ["✓ Step 1 done", "✓ Step 2 done", "✓ Step 3 done", "Step 4"]);
    assert.deepEqual(await lastSavedWeek(app), before);
    await guide.rhythm(/^Night owl/).check();
    assert.equal(await page.getByLabel("Preferred work rhythm").inputValue(), "night-owl");
    assert.equal((await lastSavedWeek(app)).settings.workRhythm, "night-owl");

    // The browser keeps the guide open, although the week is no longer empty.
    await page.reload();
    await waitUntilLoaded(page);
    assert.deepEqual(await guide.marks(), ["✓ Step 1 done", "✓ Step 2 done", "✓ Step 3 done", "Step 4"]);
    assert.ok(await guide.rhythm(/^Night owl/).isChecked());

    // The deadline from the calendar is the first work to plan.
    await guide.button("Estimate 1 deadline").click();
    const estimates = page.getByRole("region", { name: "Before planning" });
    assert.ok(await isFocused(estimates));
    await estimates.getByLabel("Estimated hours").fill("2");
    await estimates.getByRole("button", { name: "Confirm estimate and replan" }).click();
    await guide.title.getByText("Your week is set up").waitFor();
    assert.doesNotMatch(await status.innerText(), /Not known yet|wait/);
    assert.deepEqual(await guide.next(), []);
    assert.equal(await guide.button("Add a task").count(), 1);

    // It stays until the student closes it, which leaves the focus at the week's title.
    await guide.button("Close guide").click();
    await guide.card.waitFor({ state: "detached" });
    assert.ok(await isFocused(guide.weekTitle));
    await app.idle();
    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await guide.card.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the guide belongs to the week that it began in, and to a student without a plan", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const guide = guideOf(page);
    await guide.rhythm(/^Early bird/).check();
    assert.deepEqual(await guide.marks(), ["Step 1", "Step 2", "✓ Step 3 done", "Step 4"]);

    // The demo week needs no guide, and Reset weekly data begins again, also with the guide.
    await guide.button("Load demo week").click();
    await guide.card.waitFor({ state: "detached" });
    assert.ok(await isFocused(guide.weekTitle));
    await app.idle();
    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await reloaded;
    await waitUntilLoaded(page);
    assert.deepEqual(await guide.marks(), ["Step 1", "Step 2", "Step 3", "Step 4"]);

    // Next week has a card of its own while it is empty.
    await guide.addEvent("CHEM 101");
    await page.getByRole("button", { name: "Next week" }).click();
    await guide.card.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "This week" }).click();
    assert.deepEqual(await guide.marks(), ["Step 1", "✓ Step 2 done", "Step 3", "Step 4"]);

    // Whoever has a copy to load has set up their week before.
    page.on("dialog", (dialog) => void dialog.accept());
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Load a copy" }).click();
    const { text } = plannerFile("weekly", savedWeek(DECEMBER_WEEK), Date.parse(NOW));
    await (await chooser).setFiles({ name: "copy.json", mimeType: "application/json", buffer: Buffer.from(text) });
    await guide.card.waitFor({ state: "detached" });
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a week whose only class is canceled is not empty, and a class added after that is another one", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const guide = guideOf(page);
    const block = (title: string) => page.locator(".calendar-block", { hasText: title });
    const canceled = page.getByRole("region", { name: "Canceled this week" });
    await guide.addEvent("CHEM 101");
    for (const day of ["Monday", "Wednesday"]) {
      await block("CHEM 101").first().click();
      await page.getByRole("button", { name: "Canceled this week" }).click();
      await canceled.getByText(`CHEM 101, ${day}, 10:00 AM to 10:50 AM`, { exact: true }).waitFor();
    }
    assert.equal(await block("CHEM 101").count(), 0);
    assert.deepEqual(await guide.marks(), ["Step 1", "✓ Step 2 done", "Step 3", "Step 4"]);
    assert.equal(await guide.button("Load demo week").count(), 0);

    // It is still the same minute, which the ids of new events are made from.
    await guide.addEvent("PHYS 101");
    for (const left of [1, 0]) {
      await canceled.getByRole("button", { name: /^Put it back/ }).first().click();
      assert.equal(await canceled.getByRole("listitem").count(), left);
    }
    assert.deepEqual(await Promise.all([block("CHEM 101").count(), block("PHYS 101").count()]), [2, 2]);
    assert.equal(new Set((await lastSavedWeek(app)).coreFixedEvents.map(({ id }) => id)).size, 4);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the guide ends with its week", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const guide = guideOf(page);
    // Only a class or a shift comes back every week, and is what the second step is about.
    await guide.addEvent("Dentist", "personal");
    assert.deepEqual(await guide.marks(), ["Step 1", "Step 2", "Step 3", "Step 4"]);
    await guide.addEvent("CHEM 101");
    assert.deepEqual(await guide.marks(), ["Step 1", "✓ Step 2 done", "Step 3", "Step 4"]);
    await app.idle();
    await app.setTime(at("2026-12-28", "09:00"));
    await page.reload();
    await waitUntilLoaded(page);
    await page.getByRole("region", { name: /^Your week of December 21–27 is over/ }).waitFor();
    assert.equal(await guide.card.count(), 0);
    // What the new week took along can go again. A week that is empty then has its guide.
    assert.ok(await page.getByTestId("weekly-planner").locator(".calendar-block", { hasText: "CHEM 101" }).count() > 0);
    await page.getByRole("button", { name: "Got it" }).click();
    assert.ok(await isFocused(guide.weekTitle));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
