import assert from "node:assert/strict";
import test from "node:test";
import { aiNoticeId } from "../lib/loadlens/ai-notice.ts";
import { openApp, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { answerToPage } from "./helpers/schedule-reply.ts";

// These tests use the AI features of the built app in Chromium as a student who
// has not agreed to the AI Notice, so run `pnpm build` first. The provider is a
// stub.

const CLAUDE = { ANTHROPIC_API_KEY: "sk-ant-test" };

function screen({ page }: Pick<OpenApp, "page">) {
  const notice = page.getByRole("dialog", { name: "What LoadLens sends to an AI model" });
  return {
    notice,
    notNow: notice.getByRole("button", { name: "Not now" }),
    turnOff: notice.getByRole("button", { name: "Turn off AI" }),
    turnOn: notice.getByRole("button", { name: "Turn on AI" }),
    card: page.getByRole("region", { name: /^AI is o/ }),
    coach: page.getByRole("dialog", { name: "LoadLens Coach" }),
    // The planner's own button, marked ✦; the contextual card has another "Ask LoadLens".
    askLoadLens: page.getByRole("button", { name: "Ask LoadLens", exact: true }).filter({ hasText: "✦" }),
    planWithAi: page.getByRole("button", { name: "Plan with AI", exact: true }),
    planCard: page.getByTestId("plan-review-card"),
  };
}

const aiRequests = (app: OpenApp) => app.requests.filter(({ path }) => path.startsWith("/api/claude/"));

test("every AI feature first shows what it sends, and Not now sends nothing and changes nothing", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const app = await openApp({ agreedToAi: false });
  try {
    const { page } = app;
    const view = screen(app);
    const planner = page.getByTestId("weekly-planner");
    const contextualCard = page.getByRole("button", { name: "Ask LoadLens", exact: true }).filter({ hasNotText: "✦" });
    const askAboutThis = page.getByRole("button", { name: "Ask LoadLens about this" });

    /** Presses a button that needs the AI, declines, and checks that all is as before. */
    async function decline(name: string, press: () => Promise<void>, answer = () => view.notNow.click()) {
      await press();
      await view.notice.waitFor();
      assert.equal(await view.coach.count(), 0, `${name}: the Coach waits for the answer`);
      await answer();
      await view.notice.waitFor({ state: "detached" });
      assert.equal(await view.coach.count(), 0, name);
    }

    await decline("Plan with AI", () => view.planWithAi.click());
    assert.equal(await view.planWithAi.evaluate((button) => button === document.activeElement), true, "the focus is back where it was");
    await view.planCard.getByText("Local scheduler · constraints validated").waitFor();
    await decline("the Coach", () => view.askLoadLens.click(), () => page.keyboard.press("Escape"));
    await decline("the Coach, from its card", () => contextualCard.click(), () => page.mouse.click(5, 5));

    await planner.getByRole("button", { name: /Groceries/ }).first().click();
    await decline("the Coach, about one item", () => askAboutThis.click());

    // Here the notice opens above another dialog, which keeps what the student wrote.
    await planner.getByRole("button", { name: "+ Add task" }).click();
    const form = page.getByRole("dialog", { name: "Add task and replan" });
    await form.getByLabel("Task description").fill("Read chapter 4 for an hour");
    await decline("the task parser", () => form.getByRole("button", { name: "Parse into editable fields" }).click(), () => page.keyboard.press("Escape"));
    assert.equal(await form.getByLabel("Task description").inputValue(), "Read chapter 4 for an hour");
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Course planner" }).click();
    await page.getByText("Draft saved").waitFor();
    await decline("the Course Planner's Coach", () => view.askLoadLens.click());
    await decline("the Course Planner's Coach, from its card", () => contextualCard.click());
    await page.getByRole("button", { name: /^CS 2500 Data Structures, / }).first().click();
    await decline("the Course Planner's Coach, about one course", () => askAboutThis.click());

    await app.idle();
    assert.deepEqual(aiRequests(app), []);

    /** Checks that nothing of what was declined waits in the Coach. */
    async function coachStartsEmpty() {
      await view.coach.waitFor();
      assert.equal(await view.coach.getByText("Discussing:").count(), 0);
      assert.equal(await view.coach.getByRole("textbox").inputValue(), "");
    }
    await view.askLoadLens.click();
    await view.turnOn.click();
    await coachStartsEmpty();
    await page.keyboard.press("Escape");
    await view.coach.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "Weekly planner" }).click();
    await view.askLoadLens.click();
    await coachStartsEmpty();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreEnvironment();
  }
});

test("turning AI on goes on with what the student wanted, and asks no more, also after a reload and in another tab", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  let app: OpenApp | undefined;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app)));
  try {
    app = await openApp({ agreedToAi: false });
    const { page } = app;
    const view = screen(app);
    await view.card.getByRole("heading", { name: "AI is off" }).waitFor();
    await view.planWithAi.click();
    await view.turnOn.click();
    await view.planCard.getByText("AI-generated · constraints validated").waitFor();
    assert.equal(fetchStub.calls.length, 1);
    await view.card.getByRole("heading", { name: "AI is on" }).waitFor();

    await view.askLoadLens.click();
    await view.coach.waitFor();
    await app.idle();
    await page.reload();
    await waitUntilLoaded(page);
    await view.askLoadLens.click();
    await view.coach.waitFor();
    const tab = await app.openTab();
    await screen({ page: tab }).askLoadLens.click();
    await screen({ page: tab }).coach.waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    fetchStub.restore();
    await app?.close();
    restoreEnvironment();
  }
});

test("the notice above the task form lets the parser go on with what the student wrote", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const fetchStub = stubFetch(() => claudeReply({
    draft: {
      title: "Read chapter 4",
      earliestStartAt: null,
      deadlineAt: null,
      estimatedMinutes: 60,
      priority: null,
      splittingAllowed: null,
      minimumBlockMinutes: null,
      preferredLocation: null,
    },
    explicitFields: ["title", "estimatedMinutes"],
  }));
  const app = await openApp({ agreedToAi: false });
  try {
    const { page } = app;
    await page.getByTestId("weekly-planner").getByRole("button", { name: "+ Add task" }).click();
    const form = page.getByRole("dialog", { name: "Add task and replan" });
    await form.getByLabel("Task description").fill("Read chapter 4 for an hour");
    await form.getByRole("button", { name: "Parse into editable fields" }).click();
    await screen(app).turnOn.click();
    await form.getByText("The AI parser left unsupported fields blank").waitFor();
    assert.equal(await form.getByLabel("Task name").inputValue(), "Read chapter 4");
    assert.equal(JSON.parse(aiRequests(app)[0].body).text, "Read chapter 4 for an hour");
    assert.deepEqual(app.errors, []);
  } finally {
    fetchStub.restore();
    await app.close();
    restoreEnvironment();
  }
});

test("a student reads the notice again at the end of either planner, and turns AI off there", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const app = await openApp({ agreedToAi: false });
  try {
    const { page } = app;
    const view = screen(app);
    const seeWhatIsSent = view.card.getByRole("button", { name: "See what is sent" });
    // Reading it is no answer, and an answer here opens nothing else.
    await seeWhatIsSent.click();
    await view.notNow.click();
    await view.card.getByRole("heading", { name: "AI is off" }).waitFor();
    await seeWhatIsSent.click();
    await view.turnOn.click();
    await view.card.getByRole("heading", { name: "AI is on" }).waitFor();
    assert.equal(await view.coach.count(), 0);
    await seeWhatIsSent.click();
    // On a phone the title takes two lines, and the round button beside it keeps its shape.
    const desktop = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    const { height, width } = (await view.notice.getByRole("button", { name: "Close this notice" }).boundingBox())!;
    assert.equal(width, height);
    await page.setViewportSize(desktop);
    await view.notice.getByRole("button", { name: "Close", exact: true }).click();
    await view.card.getByRole("heading", { name: "AI is on" }).waitFor();

    // Another tab hears of the answer at once.
    const tab = await app.openTab();
    await page.getByRole("button", { name: "Course planner" }).click();
    await page.getByText("Draft saved").waitFor();
    await seeWhatIsSent.click();
    await view.turnOff.click();
    await view.card.getByRole("heading", { name: "AI is off" }).waitFor();
    await screen({ page: tab }).card.getByRole("heading", { name: "AI is off" }).waitFor();
    await screen({ page: tab }).planWithAi.click();
    await screen({ page: tab }).turnOn.waitFor();
    await app.idle();
    assert.deepEqual(aiRequests(app), []);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreEnvironment();
  }
});

test("a page that is older than the notice sends nothing on, and asks again after a reload", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  let restoreFallback = () => {};
  const app = await openApp({ agreedToAi: false });
  try {
    const { page } = app;
    const view = screen(app);
    await view.planWithAi.click();
    assert.equal(await view.notice.getByText("OpenRouter").count(), 0);
    await view.notNow.click();
    await view.card.getByRole("button", { name: "See what is sent" }).click();
    await view.turnOn.click();

    // From now on OpenRouter covers for Claude, which the open page has not heard of.
    restoreFallback = withEnvironment({ ...CLAUDE, OPENROUTER_API_KEY: "sk-or-test", AI_FALLBACK_PROVIDER: "openrouter" });
    await view.planWithAi.click();
    await page.getByTestId("ai-plan-marker").getByText("LoadLens sent nothing to the AI").waitFor();
    await view.planCard.getByText("Local scheduler · constraints validated").waitFor();

    await page.reload();
    await waitUntilLoaded(page);
    await view.card.getByRole("heading", { name: "AI is off" }).waitFor();
    await view.planWithAi.click();
    await view.notice.getByText("OpenRouter").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreFallback();
    restoreEnvironment();
  }
});

test("without an AI provider there is nothing to agree to, also for a student who agreed when there was one", async () => {
  const restoreEnvironment = withEnvironment({});
  const app = await openApp({ agreedToAi: false });
  try {
    const { page } = app;
    const view = screen(app);
    async function coachOpensAtOnce() {
      assert.equal(await view.card.count(), 0);
      await view.askLoadLens.click();
      await view.coach.waitFor();
      assert.equal(await view.notice.count(), 0);
    }
    await coachOpensAtOnce();
    await page.evaluate((agreed) => localStorage.setItem("loadlens-ai-notice", agreed), String(aiNoticeId(["claude"])));
    await page.reload();
    await waitUntilLoaded(page);
    await coachOpensAtOnce();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreEnvironment();
  }
});

test("in a browser that keeps nothing for the site, an answer holds until the page is left", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const app = await openApp({ agreedToAi: false });
  try {
    const { page } = app;
    const view = screen(app);
    await page.addInitScript(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      };
    });
    await page.reload();
    await waitUntilLoaded(page);
    await view.askLoadLens.click();
    await view.turnOn.click();
    await view.coach.waitFor();
    await page.keyboard.press("Escape");
    await view.coach.waitFor({ state: "detached" });
    await view.askLoadLens.click();
    await view.coach.waitFor();
    await page.reload();
    await waitUntilLoaded(page);
    await view.askLoadLens.click();
    await view.turnOn.waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreEnvironment();
  }
});
