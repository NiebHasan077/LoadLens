import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import { eventually, focusedName, type OpenApp, openApp } from "./helpers/browser-app.ts";
import { chemistry, importScreen, TUESDAY_MORNING } from "./helpers/calendar-import.ts";
import { at, event, FRIDAY, MONDAY, saved, task, TUESDAY, WEDNESDAY, week } from "./helpers/december-week.ts";
import { quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { claudeReply, holdBack, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek } from "./helpers/saved-week.ts";
import { answerToPage, planRequests } from "./helpers/schedule-reply.ts";

// These tests click through the Weekly Planner's Plan with AI button in the
// built app in Chromium, so run `pnpm build` first. The model is a stub that
// returns the local scheduler's own plan for the week the page sent, with a few
// blocks at another time where a test asks for it.

const LOCAL = "Local scheduler · constraints validated";
const AI = "AI-generated · constraints validated";

/** Two blocks of the demo week at other times that every rule allows. */
const MOVES = {
  "2026-09-18T09:00:00-05:00": "2026-09-18T08:00:00-05:00",
  "2026-09-19T12:00:00-05:00": "2026-09-19T15:00:00-05:00",
};
const MOVED = "This is the AI plan. 2 of 12 blocks start at another time than in the local plan.";
const FAILED = "The AI could not make a plan this time, and nothing on your calendar has changed. You can try again.";

function planner(page: Page) {
  const calendar = page.getByTestId("weekly-planner").locator(".calendar-card");
  const marker = page.getByTestId("ai-plan-marker");
  const status = marker.getByRole("status");
  return {
    // The kicker above the week grid names the engine behind the plan shown.
    async engine() {
      const local = await calendar.getByText(LOCAL, { exact: true }).count();
      const ai = await calendar.getByText(AI, { exact: true }).count();
      assert.equal(local + ai, 1, "the week grid names exactly one engine");
      return local ? "local" : "ai";
    },
    /** The lines above the calendar about the AI plan. */
    lines: () => status.locator("p").allInnerTexts(),
    /** The names of the week's flexible blocks, in the order of the days. */
    blocks: () => calendar.locator(".calendar-block.task").evaluateAll(
      (found) => found.map((block) => block.getAttribute("aria-label")),
    ),
    calendar,
    marker,
    status,
    review: page.getByTestId("plan-review-card"),
    planWithAi: page.getByRole("button", { name: "Plan with AI", exact: true }),
    tryAnother: page.getByRole("button", { name: "Try another AI plan", exact: true }),
  };
}

async function replanFromTaskEditor(page: Page) {
  await page.getByRole("button", { name: /^Groceries, .* task$/ }).first().click();
  const editor = page.getByRole("dialog");
  await editor.getByRole("button", { name: "Save task and replan" }).click();
  await editor.waitFor({ state: "detached" });
}

test("the week starts on the local scheduler, and only Plan with AI asks for an AI plan", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app)));
  try {
    app = await openApp();
    const { page } = app;
    const view = planner(page);
    await app.idle();

    // No AI on load, and no planning-method switch to choose it.
    assert.equal(await view.engine(), "local");
    assert.deepEqual(await view.lines(), []);
    assert.equal(planRequests(app).length, 0);
    assert.equal(await page.getByText(/Planning method/i).count(), 0);

    // The stub answers with the local plan, so there is nothing to go back to.
    await view.planWithAi.click();
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await view.lines(), ["This is the AI plan. Every block starts at the same time as in the local plan."]);
    assert.equal(await page.getByRole("button", { name: "Use the local plan" }).count(), 0);
    assert.equal(await view.calendar.getByText("Moved by the AI").count(), 0);
    assert.equal(await view.engine(), "ai");
    assert.equal(await view.review.getByText(AI, { exact: true }).count(), 1);
    assert.equal(planRequests(app).length, 1);

    // Editing the week replans locally and asks for nothing.
    await replanFromTaskEditor(page);
    await app.idle();
    assert.equal(await view.engine(), "local");
    assert.deepEqual(await view.lines(), []);
    assert.equal(await view.review.getByText(LOCAL, { exact: true }).count(), 1);
    assert.equal(planRequests(app).length, 1);

    // Nor does restoring the saved week when the page loads again.
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    assert.equal(await view.engine(), "local");
    assert.equal(planRequests(app).length, 1);
    assert.equal(fetchStub.calls.length, 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the local plan stays until the AI plan is ready, and then LoadLens says what moved and why", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const { held, release } = holdBack();
  const fetchStub = stubFetch(async () => {
    await held;
    return claudeReply(answerToPage(app, MOVES));
  });
  try {
    app = await openApp();
    const { page } = app;
    const view = planner(page);
    const localBlocks = await view.blocks();

    await view.planWithAi.click();
    await view.status.getByText("An AI plan is on its way.").waitFor();
    assert.equal(await view.engine(), "local");
    assert.deepEqual(await view.blocks(), localBlocks);
    // The button is off now, and keeps the focus for the student who used the keyboard.
    assert.equal(await view.planWithAi.isDisabled(), true);
    assert.equal(await focusedName(page), "Plan with AI");

    release();
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await view.lines(), [MOVED]);
    assert.equal(await view.engine(), "ai");

    // The blocks that moved say so in the calendar, and in the list of the week.
    const aiBlocks = await view.blocks();
    assert.deepEqual(aiBlocks.filter((block) => !localBlocks.includes(block)), [
      "Grade weekly lab submissions, Friday, 8:00 AM to 9:00 AM, moved from Fri 9:00 AM, must task",
      "Groceries, Saturday, 3:00 PM to 4:30 PM, moved from Sat 12:00 PM, should task",
    ]);
    assert.equal(await view.calendar.locator(".calendar-block.moved").count(), 2);
    await view.calendar.getByText("Moved by the AI").waitFor();
    await view.calendar.getByText("View an accessible schedule list").click();
    await view.calendar.getByText("Should do · Planned · moved from Sat 12:00 PM").waitFor();

    // The review holds both plans side by side and names each move.
    const comparison = view.review.locator("#plan-comparison");
    assert.deepEqual(await comparison.locator("tr").evaluateAll(
      (rows) => rows.map((row) => [...row.children].map((cell) => cell.textContent)),
    ), [
      ["", "AI plan", "Local plan"],
      ["Blocks outside 9 AM to 8 PM", "3", "2"],
      ["Work on the busiest day", "4h", "4h"],
      ["Gap between the busiest and the lightest day", "2h 30m", "2h 30m"],
    ]);
    assert.deepEqual(await comparison.getByRole("listitem").allInnerTexts(), [
      "Grade weekly lab submissions (1h): Fri 8:00 AM instead of Fri 9:00 AM. Now outside 9 AM to 8 PM.",
      "Groceries (1h 30m): Sat 3:00 PM instead of Sat 12:00 PM. Comes later.",
    ]);
    // With less motion the page jumps, so the place where it lands can be read at once.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await view.marker.getByRole("link", { name: "See what moved" }).click();
    const [top, headerEnds, screenEnds] = await page.evaluate(() => [
      document.getElementById("plan-comparison")!.getBoundingClientRect().top,
      document.querySelector(".topbar")!.getBoundingClientRect().bottom,
      window.innerHeight,
    ]);
    assert.ok(top >= headerEnds && top < screenEnds / 2, `it starts at ${top}, below the header's ${headerEnds}`);

    // Loading the page again brings both back, though only the AI plan is saved.
    await app.idle();
    await page.reload();
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await view.lines(), [MOVED]);
    assert.deepEqual(await view.blocks(), aiBlocks);

    // The local plan is one press away, and so is the AI plan after it.
    await view.marker.getByRole("button", { name: "Use the local plan" }).click();
    assert.deepEqual(await view.lines(), ["You are back on the local plan. Choose Plan with AI to see an AI plan again."]);
    assert.deepEqual([await view.engine(), await view.blocks()], ["local", localBlocks]);
    assert.equal(await view.planWithAi.evaluate((button) => button === document.activeElement), true);
    assert.equal((await lastSavedWeek(app)).planSource, "deterministic");
    await page.keyboard.press("Enter");
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await view.blocks(), aiBlocks);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("an AI plan is held against the hours that the chosen rhythm prefers", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app, {
    "2026-09-17T08:00:00-05:00": "2026-09-17T20:00:00-05:00",
  })));
  try {
    app = await openApp();
    const { page } = app;
    const view = planner(page);
    await page.getByLabel("Preferred work rhythm").selectOption("early-bird");
    await view.planWithAi.click();
    await view.status.getByText("This is the AI plan.").waitFor();

    const comparison = view.review.locator("#plan-comparison");
    const rows = await comparison.locator("tr").evaluateAll(
      (found) => found.map((row) => [...row.children].map((cell) => cell.textContent)),
    );
    assert.deepEqual(rows.slice(0, 3), [
      ["", "AI plan", "Local plan"],
      ["Blocks outside 8 AM to 8 PM", "3", "2"],
      ["Blocks outside your work rhythm", "9", "8"],
    ]);
    assert.deepEqual(await comparison.getByRole("listitem").allInnerTexts(), [
      "Grade weekly lab submissions (1h): Thu 8:00 PM instead of Thu 8:00 AM. Now outside 8 AM to 8 PM. No longer fits your work rhythm.",
    ]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("an AI plan can bring work within the preferred hours where the local scheduler found no room", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app, {
    [at(MONDAY, "08:00")]: at(MONDAY, "19:00"),
    [at(MONDAY, "19:00")]: at(TUESDAY, "09:00"),
  })));
  try {
    app = await openApp({ now: at(MONDAY, "07:00"), start: "new" });
    const view = planner(app.page);
    // Beside the shift Monday has one preferred hour, and the essay is planned first and takes it.
    await openSavedWeek(app, saved(week([
      task("Essay", 60, { deadlineAt: at(FRIDAY, "20:00") }),
      task("Quiz review", 60, { priority: "should", deadlineAt: at(MONDAY, "21:00") }),
    ], [event("Work shift", at(MONDAY, "09:00"), at(MONDAY, "18:00"))])));
    await view.planWithAi.click();
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await view.review.locator("#plan-comparison").getByRole("listitem").allInnerTexts(), [
      "Quiz review (1h): Mon 7:00 PM instead of Mon 8:00 AM. Now within 9 AM to 8 PM.",
      "Essay (1h): Tue 9:00 AM instead of Mon 7:00 PM. Takes work off Monday, the busiest day.",
    ]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("going back to the local plan and to the AI plan again asks the model once", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app, {
    ...MOVES,
    "2026-09-14T12:45:00-05:00": "2026-09-14T19:00:00-05:00",
    "2026-09-17T14:45:00-05:00": "2026-09-17T16:30:00-05:00",
    "2026-09-20T09:00:00-05:00": "2026-09-20T10:15:00-05:00",
    "2026-09-20T19:00:00-05:00": "2026-09-20T15:00:00-05:00",
  })));
  try {
    app = await openApp();
    const view = planner(app.page);
    const last = view.review.getByText("Sun 3:00 PM instead of Sun 7:00 PM. Comes sooner.");
    for (let round = 1; round <= 2; round += 1) {
      await view.planWithAi.click();
      await view.status.getByText("This is the AI plan. 6 of 12 blocks start at another time").waitFor();
      // Only the first five are in view, so that the review stays short.
      assert.equal(await last.isVisible(), false);
      await view.review.getByText("1 more", { exact: true }).click();
      assert.equal(await last.isVisible(), true);
      await view.review.getByRole("button", { name: "Use the local plan" }).click();
      await view.status.getByText("You are back on the local plan.").waitFor();
    }
    assert.equal(fetchStub.calls.length, 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a plan that the AI makes after an import ends the offer to take that import back", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app)));
  try {
    app = await openApp(TUESDAY_MORNING);
    await openSavedWeek(app, saved(week([task("Essay", 60, { earliestStartAt: at(WEDNESDAY, "08:00") })])));
    const view = planner(app.page);
    const calendar = importScreen(app);
    await calendar.bringIn(chemistry("09"));
    await calendar.undo.waitFor();

    // Undo would take the AI plan away too, together with the class.
    await view.planWithAi.click();
    await view.calendar.getByText(AI, { exact: true }).waitFor();
    assert.equal(await calendar.undo.count(), 0);
    assert.ok((await lastSavedWeek(app)).coreFixedEvents.some(({ title }) => title === "CHEM 101"));
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a change to the week while the AI works drops the request, whatever comes of it", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const dropped = [
    "You changed what is on screen before the AI plan was ready, so LoadLens dropped that request. Choose Plan with AI to ask again.",
  ];
  const restoreWarnings = quietServerWarnings();
  try {
    for (const hasPlan of [true, false]) {
      let app: OpenApp | null = null;
      const { held, release } = holdBack();
      const fetchStub = stubFetch(async () => {
        await held;
        return claudeReply(hasPlan ? answerToPage(app, MOVES) : { placements: [] });
      });
      try {
        app = await openApp();
        const { page } = app;
        const view = planner(page);
        await view.planWithAi.click();
        await view.status.getByText("An AI plan is on its way.").waitFor();

        await replanFromTaskEditor(page);
        assert.deepEqual(await view.lines(), dropped);
        assert.equal(await view.planWithAi.isEnabled(), true);
        await eventually(() => fetchStub.calls[0].signal?.aborted, "the model still works on a plan that was dropped");
        const blocks = await view.blocks();
        release();
        await app.idle();
        assert.deepEqual([await view.engine(), await view.lines(), await view.blocks()], ["local", dropped, blocks]);

        // The next change to the week leaves nothing more to say about it.
        await replanFromTaskEditor(page);
        assert.deepEqual(await view.lines(), []);
        assert.deepEqual(app.errors, []);
      } finally {
        release();
        await app?.close();
        fetchStub.restore();
      }
    }
  } finally {
    restoreWarnings();
    restoreEnvironment();
  }
});

test("a request that brings no plan leaves the week as it is, on the local plan as on the AI plan", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const { held, release } = holdBack();
  // The first request gets answers without a schedule. The second gets a plan,
  // which the third repeats and so is turned down as no other plan.
  const fetchStub = stubFetch(async () => {
    const asked = planRequests(app!).length;
    if (asked === 1) return claudeReply({ placements: [] });
    if (asked === 3) await held;
    return claudeReply(answerToPage(app, MOVES));
  });
  const restoreWarnings = quietServerWarnings();
  try {
    app = await openApp();
    const { page } = app;
    const view = planner(page);
    const localBlocks = await view.blocks();

    await view.planWithAi.click();
    await view.status.getByText(FAILED).waitFor();
    assert.deepEqual([await view.engine(), await view.lines(), await view.blocks()], ["local", [FAILED], localBlocks]);

    await view.planWithAi.click();
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await view.lines(), [MOVED]);
    const aiBlocks = await view.blocks();
    const review = await view.review.innerText();

    // The AI plan and its review stay while another one is made, and after that fails.
    await view.tryAnother.click();
    await view.status.getByText("Another AI plan is on its way.").waitFor();
    assert.equal(await view.engine(), "ai");
    assert.deepEqual([await view.blocks(), await view.review.innerText()], [aiBlocks, review]);
    release();
    await view.status.getByText(FAILED).waitFor();
    assert.deepEqual([await view.engine(), await view.lines()], ["ai", [FAILED, MOVED]]);
    assert.deepEqual([await view.blocks(), await view.review.innerText()], [aiBlocks, review]);
    assert.equal(planRequests(app).length, 3);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    restoreWarnings();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("after the saved week fails to load, Plan with AI still answers, and nothing is saved", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app)));
  const database = withFailingPlanReads();
  const restoreWarnings = quietServerWarnings();
  try {
    app = await openApp({ database });
    const { page } = app;
    const view = planner(page);
    await app.idle();

    // The planner waits for its load to finish before it asks for an AI
    // plan, and a failed load finishes it too.
    database.failing.add("weekly");
    await page.reload();
    await page.getByRole("button", { name: "Load demo week" }).click();
    await page.getByText("Saved week did not load. Changes are not saved; reload to try again.").waitFor();
    const saves = app.requests.filter((request) => request.method === "PUT").length;
    await view.planWithAi.click();
    await view.status.getByText("This is the AI plan.").waitFor();
    assert.equal(await view.engine(), "ai");
    await new Promise((resolve) => setTimeout(resolve, 800));
    await app.idle();
    assert.equal(app.requests.filter((request) => request.method === "PUT").length, saves);
    assert.deepEqual(app.errors, []);
  } finally {
    restoreWarnings();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});
