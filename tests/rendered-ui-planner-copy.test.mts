import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import type { Page } from "playwright";
import type { CoursePlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { LARGEST_PLANNER_FILE, plannerFile } from "../lib/loadlens/planner-file.ts";
import { eventually, openApp, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import { at, DECEMBER_WEEK, event, FRIDAY, MONDAY, task } from "./helpers/december-week.ts";
import { quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests save copies to files and load them in the built app in
// Chromium, so run `pnpm build` first. The AI model is a stub.

const NOW = at(MONDAY, "06:30");
const REPLACES_WEEK =
  "Replace your week with the copy in your file? To go back later, cancel and save a copy of what you have first.";

/** A student's own week, which no other browser has. */
const MY_WEEK = savedWeek(DECEMBER_WEEK, {
  extraEvents: [{ ...event("dentist", at(FRIDAY, "16:00"), at(FRIDAY, "16:45")), title: "Dentist" }],
});
const COPY_OF_MY_WEEK = plannerFile("weekly", MY_WEEK, Date.parse(NOW)).text;

function saves(app: OpenApp) {
  return app.requests.filter(({ method }) => method === "PUT").length;
}

function copyCard(page: Page) {
  const card = page.getByRole("region", { name: /^Keep your (week|week and the next one|course draft) in a file$/ });
  return {
    load: card.getByRole("button", { name: "Load a copy" }),
    problem: card.getByRole("alert"),
    save: card.getByRole("button", { name: "Save a copy" }),
    status: card.getByRole("status"),
  };
}

/** Saves a copy and returns the file that the browser downloads. */
async function saveCopy(page: Page) {
  const download = page.waitForEvent("download");
  await copyCard(page).save.click();
  const file = await download;
  return { name: file.suggestedFilename(), text: await readFile(await file.path(), "utf8") };
}

async function loadCopy(page: Page, text: string | Buffer, name = "loadlens-week.json") {
  const chooser = page.waitForEvent("filechooser");
  await copyCard(page).load.click();
  await (await chooser).setFiles({ name, mimeType: "application/json", buffer: Buffer.from(text) });
}

/** Answers every question of the page with `answer` from now on, and lists the questions. */
function answerQuestions(page: Page, answer: "accept" | "dismiss") {
  const questions: string[] = [];
  page.removeAllListeners("dialog");
  page.on("dialog", (dialog) => {
    questions.push(dialog.message());
    void dialog[answer]();
  });
  return questions;
}

const dentist = (page: Page) => page.getByRole("button", { name: /^Dentist/ });

test("a copy of the week opens in another browser, which then keeps it", async () => {
  let copy = { name: "", text: "" };
  const first = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = first;
    await page.evaluate(() => localStorage.setItem("loadlens-canvas", JSON.stringify({
      url: "https://canvas.school.edu/feeds/calendars/user_secret.ics", decided: [],
    })));
    await openSavedWeek(first, MY_WEEK);
    copy = await saveCopy(page);
    assert.equal(copy.name, `loadlens-week-${MONDAY}.json`);
    assert.match(await copyCard(page).status.innerText(), new RegExp(copy.name));
    assert.doesNotMatch(copy.text, /user_secret|canvas\.school/);
    assert.deepEqual(first.errors, []);
  } finally {
    await first.close();
  }

  const second = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = second;
    const questions = answerQuestions(page, "accept");
    await loadCopy(page, copy.text, copy.name);
    await dentist(page).first().waitFor();
    assert.equal(await copyCard(page).status.innerText(), "Loaded. What you see above now comes from your file.");
    // The button is at the end of the page, and the week at its start.
    await page.waitForFunction(() => window.scrollY === 0);
    assert.deepEqual(questions, [], "it asked before replacing an empty week");
    assert.deepEqual(await lastSavedWeek(second), MY_WEEK);

    const savesBefore = saves(second);
    await page.reload();
    await waitUntilLoaded(page);
    await second.idle();
    assert.ok(await dentist(page).first().isVisible());
    assert.equal(saves(second), savesBefore);
    assert.deepEqual(second.errors, []);
  } finally {
    await second.close();
  }
});

test("a copy replaces the student's own week only when they agree", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const own = savedWeek(DECEMBER_WEEK);
    await openSavedWeek(app, own);
    await page.evaluate(() => localStorage.setItem("loadlens-canvas", JSON.stringify({
      url: "https://canvas.school.edu/feeds/calendars/user_secret.ics", decided: ["event-1/2026-12-22T15:00:00.000Z"],
    })));
    const savesBefore = saves(app);
    let questions = answerQuestions(page, "dismiss");
    await loadCopy(page, COPY_OF_MY_WEEK);
    await eventually(() => questions.length > 0, "the planner did not ask");
    await app.idle();
    assert.deepEqual(questions, [REPLACES_WEEK]);
    assert.equal(await dentist(page).count(), 0);
    assert.equal(saves(app), savesBefore);

    // A browser reports the same file again only when the input holds none.
    assert.equal(await page.locator("input[type=file]").evaluate((input: HTMLInputElement) => input.files?.length), 0);
    questions = answerQuestions(page, "accept");
    await loadCopy(page, COPY_OF_MY_WEEK);
    await dentist(page).first().waitFor();
    assert.deepEqual(questions, [REPLACES_WEEK]);
    assert.deepEqual(await lastSavedWeek(app), MY_WEEK);
    // What was left out of the replaced week can be offered to this one.
    assert.deepEqual(
      JSON.parse(await page.evaluate(() => localStorage.getItem("loadlens-canvas") ?? "")),
      { url: "https://canvas.school.edu/feeds/calendars/user_secret.ics", decided: [] },
    );
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a copy of a week that is over goes on with the new week", async () => {
  const app = await openApp({ now: "2026-12-29T10:00:00-06:00", start: "new" });
  try {
    const { page } = app;
    await loadCopy(page, COPY_OF_MY_WEEK);
    const card = page.getByRole("region", { name: "Your week of December 21–27 is over, so here is a new one to plan" });
    await card.waitFor();
    assert.match(await card.innerText(), /Left behind, as events that happen once: .*Dentist/);
    assert.equal((await lastSavedWeek(app)).settings.horizonStartAt, "2026-12-28T08:00:00-06:00");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a loaded copy drops the AI plan request and the Coach's Undo of the week before", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // First the Coach's answer, and then an AI plan that never comes in time.
  const fetchStub = stubFetch(async (_call, index) => {
    if (index > 0) await held;
    return claudeReply(index > 0 ? {} : {
      type: "change_proposal",
      message: "Delete the groceries.",
      citedFactIds: [],
      operation: "delete",
      itemKind: "flexible-task",
      targetId: "groceries",
      changes: [],
    });
  });
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    const undo = page.getByRole("button", { name: "↶ Undo last change" });
    const openCoach = () =>
      page.getByRole("button", { name: "Ask LoadLens", exact: true }).filter({ hasText: "✦" }).click();
    answerQuestions(page, "accept");
    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, { tasks: [task("thesis", 120), task("groceries", 60)] }));
    await openCoach();
    await drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill("Delete the groceries.");
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    await drawer.getByRole("button", { name: "Apply", exact: true }).click();
    await undo.waitFor();
    await drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await page.getByRole("button", { name: "Plan with AI", exact: true }).click();
    await page.getByText("Preparing AI proposal", { exact: true }).waitFor();

    await loadCopy(page, COPY_OF_MY_WEEK);
    await dentist(page).first().waitFor();
    assert.equal(await page.getByText("Preparing AI proposal", { exact: true }).count(), 0);
    await openCoach();
    await drawer.waitFor();
    assert.equal(await undo.count(), 0);
    release();
    assert.deepEqual(await lastSavedWeek(app), MY_WEEK);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a file that LoadLens cannot load changes nothing and says why", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const { problem, status } = copyCard(page);
    const courseDraft = plannerFile("courses", { selectedIds: [], commitments: [] }, Date.parse(NOW)).text;
    const files: Array<[string | Buffer, string]> = [
      ["Dentist on Friday", "This file is not a copy that LoadLens saved."],
      [COPY_OF_MY_WEEK.replace('"tasks":[', '"tasks":[null,'), "This copy is damaged, so nothing was loaded."],
      [courseDraft, "This copy holds a course draft. Load it in the Course planner."],
      [Buffer.alloc(LARGEST_PLANNER_FILE + 1, "a"), "This file is too large to be a copy that LoadLens saved."],
    ];
    for (const [text, message] of files) {
      await loadCopy(page, text);
      await problem.filter({ hasText: message }).waitFor();
    }
    await app.idle();
    assert.equal(saves(app), 0);
    assert.ok(await page.getByRole("button", { name: "Load demo week" }).isVisible());

    await loadCopy(page, COPY_OF_MY_WEEK);
    await status.filter({ hasText: "Loaded." }).waitFor();
    assert.equal(await problem.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a page that saves nothing still saves a copy, but loads none", async () => {
  const database = withFailingPlanReads();
  const app = await openApp({ database, now: NOW, start: "new" });
  const restoreWarnings = quietServerWarnings();
  try {
    const { page } = app;
    const other = await app.openTab();
    await openSavedWeek(app, MY_WEEK);
    // The other tab still shows an empty week, and what it changes is not saved.
    await other.getByRole("button", { name: "Load demo week" }).click();
    await other.getByText("Changes not saved").waitFor();
    assert.equal(await copyCard(other).load.count(), 0);
    assert.match((await saveCopy(other)).name, /^loadlens-week-2026-09-14/);

    database.failing.add("weekly");
    await page.reload();
    await page.getByText("Saved week did not load. Changes are not saved; reload to try again.").waitFor();
    assert.equal(await copyCard(page).load.count(), 0);
    assert.equal((await saveCopy(page)).name, `loadlens-week-${MONDAY}.json`);
    assert.deepEqual(app.errors, []);
  } finally {
    restoreWarnings();
    await app.close();
  }
});

test("a week that LoadLens could not load again is not put in a file", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    // Every form refuses such a location, so it can only come from a saved week.
    const [first, ...rest] = MY_WEEK.coreFixedEvents;
    await openSavedWeek(app, { ...MY_WEEK, coreFixedEvents: [{ ...first, location: "moon" as never }, ...rest] });
    await copyCard(page).save.click();
    await copyCard(page).problem.filter({ hasText: "LoadLens cannot put your week in a file." }).waitFor();
    assert.equal(await copyCard(page).status.innerText(), "");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a course draft comes back from its file after a reset", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const storedDraft = async () => {
      await app.idle();
      return page.evaluate(async () => {
        const answer = await fetch("/api/planner-state?scope=courses");
        return (await answer.json() as { state: CoursePlannerSnapshot | null }).state;
      });
    };
    const questions = answerQuestions(page, "accept");
    const dataStructures = page.getByTestId("course-toggle-cs-2500-a");
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await page.getByText("Draft saved").waitFor();
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    const draft = await storedDraft();
    assert.ok(draft && !draft.selectedIds.includes("cs-2500-a"));
    const copy = await saveCopy(page);
    assert.equal(copy.name, `loadlens-courses-${MONDAY}.json`);

    const reloaded = page.waitForEvent("load");
    await page.getByRole("button", { name: "Reset course draft" }).click();
    await reloaded;
    await page.getByText("Draft saved").waitFor();
    assert.ok(await dataStructures.isChecked());
    await loadCopy(page, copy.text, copy.name);
    await copyCard(page).status.filter({ hasText: "Loaded. What you see above now comes from your file." }).waitFor();
    assert.equal(await dataStructures.isChecked(), false);
    assert.deepEqual(await storedDraft(), draft);
    assert.deepEqual(questions, [], "it asked before replacing the sample draft");

    // Now the draft on screen is the student's own.
    await loadCopy(page, copy.text, copy.name);
    await eventually(() => questions.length > 0, "the planner did not ask");
    assert.deepEqual(questions, [REPLACES_WEEK.replace("your week", "your course draft")]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
