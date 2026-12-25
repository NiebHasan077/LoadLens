import assert from "node:assert/strict";
import test from "node:test";
import type { Locator, Page } from "playwright";
import { eventually, openApp, type OpenApp } from "./helpers/browser-app.ts";
import { icsFile, importScreen, LAB, TUESDAY_MORNING } from "./helpers/calendar-import.ts";
import { at, saved, task, week, WEDNESDAY } from "./helpers/december-week.ts";
import { claudeReply, holdBack, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { openSavedWeek } from "./helpers/saved-week.ts";

// These tests follow the requests that the built app sends to its AI routes,
// in Chromium, so run `pnpm build` first. The model is a stub.

const CLAUDE = { ANTHROPIC_API_KEY: "sk-ant-test" };
const TURNED_OFF = "You turned AI off, so LoadLens ended this request.";

/** Each feature that asks a model, except the plan: its dialog, how to ask there, and where it says what went wrong. */
function dialogs(page: Page) {
  const planner = page.getByTestId("weekly-planner");
  const feature = (name: string, open: Locator, ask: (dialog: Locator) => Promise<void>, problemIn: (dialog: Locator) => Locator) => {
    const dialog = page.getByRole("dialog", { name });
    return {
      name,
      dialog,
      problem: problemIn(dialog),
      async ask() {
        await open.click();
        await dialog.waitFor();
        await ask(dialog);
      },
    };
  };
  return {
    coach: feature(
      "LoadLens Coach",
      planner.getByRole("button", { name: "Ask LoadLens", exact: true }).filter({ hasText: "✦" }),
      async (dialog) => {
        await dialog.getByRole("textbox").fill("How busy am I?");
        await dialog.getByRole("textbox").press("Enter");
      },
      (dialog) => dialog.getByRole("log"),
    ),
    syllabus: feature(
      "Read a syllabus",
      planner.getByRole("button", { name: "Read a syllabus" }),
      async (dialog) => {
        await dialog.getByLabel("Text of the syllabus").fill("CHEM 101. Lab report: Dec 30");
        await dialog.getByRole("button", { name: "Find deadlines" }).click();
      },
      (dialog) => dialog.getByRole("alert"),
    ),
    task: feature(
      "Add task and replan",
      planner.getByRole("button", { name: "+ Add task" }),
      async (dialog) => {
        await dialog.getByLabel("Task description").fill("Read chapter 4 for an hour");
        await dialog.getByRole("button", { name: "Parse into editable fields" }).click();
      },
      (dialog) => dialog,
    ),
  };
}

/** A model that never answers, and a way to wait until it works on another request. */
function silentModel() {
  const { held, release } = holdBack();
  const fetchStub = stubFetch(async () => {
    await held;
    return claudeReply({});
  });
  let seen = 0;
  return {
    async nextCall(name: string) {
      seen += 1;
      const call = await eventually(() => fetchStub.calls[seen - 1], `${name}: the model was not asked`);
      assert.equal(call.signal?.aborted, false, name);
      return {
        ended: () => eventually(() => call.signal?.aborted, `${name}: the model still works on it`),
      };
    },
    restore() {
      release();
      fetchStub.restore();
    },
  };
}

async function openWeekWithWork() {
  const app = await openApp(TUESDAY_MORNING);
  await openSavedWeek(app, saved(week([task("Essay", 120, { earliestStartAt: at(WEDNESDAY, "09:00") })])));
  return app;
}

test("turning AI off ends what the AI works on in every feature, also from another tab", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const model = silentModel();
  let app: OpenApp | undefined;
  try {
    app = await openWeekWithWork();
    const { page } = app;
    const marker = page.getByTestId("ai-plan-marker");
    const planWithAi = page.getByRole("button", { name: "Plan with AI", exact: true });

    /** Answers the notice in a tab where nothing covers its card. */
    async function turnAi(state: "off" | "on", tab: Page) {
      await tab.getByRole("button", { name: "See what is sent" }).click();
      await tab.getByRole("button", { name: `Turn ${state} AI` }).click();
      await tab.getByRole("heading", { name: `AI is ${state}` }).waitFor();
    }

    await planWithAi.click();
    const plan = await model.nextCall("Plan with AI");
    await turnAi("off", page);
    await marker.getByText(TURNED_OFF).waitFor();
    assert.equal(await planWithAi.isEnabled(), true);
    await plan.ended();
    await turnAi("on", page);

    const other = await app.openTab();
    const { coach, syllabus, task: form } = dialogs(page);
    for (const { ask, dialog, name, problem } of [coach, syllabus, form]) {
      await ask();
      const call = await model.nextCall(name);
      await turnAi("off", other);
      await problem.getByText(TURNED_OFF).waitFor();
      assert.equal(await dialog.getByRole("button", { name: "Retry" }).count(), 0, name);
      await call.ended();
      await turnAi("on", other);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
    }
    assert.deepEqual(app.errors, []);
  } finally {
    model.restore();
    await app?.close();
    restoreEnvironment();
  }
});

test("a dialog that closes ends what it has asked the AI, and the Coach goes on", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const model = silentModel();
  let app: OpenApp | undefined;
  try {
    app = await openWeekWithWork();
    const { page } = app;
    const { coach, syllabus, task: form } = dialogs(page);
    for (const { ask, dialog, name } of [syllabus, form]) {
      await ask();
      const call = await model.nextCall(name);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await call.ended();
    }
    await coach.ask();
    await model.nextCall(coach.name);
    await page.keyboard.press("Escape");
    await coach.dialog.waitFor({ state: "detached" });
    await app.page.getByTestId("weekly-planner").getByRole("button", { name: "Ask LoadLens", exact: true }).filter({ hasText: "✦" }).click();
    await coach.dialog.locator(".coach-waiting").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    model.restore();
    await app?.close();
    restoreEnvironment();
  }
});

test("the Coach, a calendar and a syllabus work in a browser that lacks what Safari got in 17.4", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const answers = [
    {
      type: "clarification",
      message: "Which day do you mean?",
      citedFactIds: [],
      operation: "none",
      itemKind: "none",
      targetId: "none",
      changes: [],
    },
    {
      course: "CHEM 101",
      deadlines: [
        { title: "Lab report", kind: "work", date: "2026-12-30", time: null, zone: null, quote: "Lab report: Dec 30" },
      ],
    },
  ];
  const fetchStub = stubFetch((_call, index) => claudeReply(answers[index]));
  const app = await openApp(TUESDAY_MORNING);
  try {
    const { page } = app;
    await page.addInitScript(() => {
      for (const [owner, name] of [[AbortSignal, "any"], [Map, "groupBy"], [Object, "groupBy"]] as const) {
        Reflect.deleteProperty(owner, name);
      }
    });
    await page.reload();
    const { coach, syllabus } = dialogs(page);
    await coach.ask();
    await coach.problem.getByText("Which day do you mean?").waitFor();
    assert.equal(await page.evaluate(() => "any" in AbortSignal || "groupBy" in Map), false);
    await page.keyboard.press("Escape");

    await syllabus.ask();
    assert.equal(await syllabus.dialog.getByRole("checkbox", { name: "Lab report [CHEM 101]" }).isChecked(), true);
    await syllabus.dialog.getByRole("button", { name: "Add to my planner" }).click();

    const calendar = importScreen(app);
    await calendar.open();
    await calendar.file.setInputFiles(icsFile(LAB));
    await calendar.add.click();
    await calendar.block("Organic Lab").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    fetchStub.restore();
    await app.close();
    restoreEnvironment();
  }
});
