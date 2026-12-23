import assert from "node:assert/strict";
import test from "node:test";
import type { Page } from "playwright";
import type { SchedulingInput } from "../lib/loadlens/types.ts";
import { type OpenApp, openApp } from "./helpers/browser-app.ts";
import { quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { validSchedule } from "./helpers/schedule-reply.ts";

// These tests click through the Weekly Planner's Plan with AI button in the
// built app in Chromium, so run `pnpm build` first. The model is a stub that
// returns the local scheduler's own plan for the week the page sent.

const LOCAL = "Local scheduler · constraints validated";
const AI = "AI-generated · constraints validated";

function planRequests(app: OpenApp) {
  return app.requests.filter((request) => request.method === "POST" && request.path === "/api/claude/plan-proposal");
}

function lastWeekSent(app: OpenApp | null) {
  assert.ok(app, "the provider was called before the app opened");
  const last = planRequests(app).at(-1);
  assert.ok(last, "the provider was called without a plan request");
  return (JSON.parse(last.body) as { input: SchedulingInput }).input;
}

function planner(page: Page) {
  const calendar = page.getByTestId("weekly-planner").locator(".calendar-card");
  return {
    // The kicker above the week grid names the engine behind the plan shown.
    async engine() {
      const local = await calendar.getByText(LOCAL, { exact: true }).count();
      const ai = await calendar.getByText(AI, { exact: true }).count();
      assert.equal(local + ai, 1, "the week grid names exactly one engine");
      return local ? "local" : "ai";
    },
    review: page.getByTestId("claude-schedule-card"),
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
  const fetchStub = stubFetch(() => claudeReply(validSchedule(lastWeekSent(app))));
  try {
    app = await openApp();
    const { page } = app;
    const view = planner(page);
    await app.idle();

    // No AI on load, and no planning-method switch to choose it.
    assert.equal(await view.engine(), "local");
    assert.equal(planRequests(app).length, 0);
    assert.equal(await page.getByText(/Planning method/i).count(), 0);
    assert.equal(await page.getByText(/Validated fallback proposal/i).count(), 0);

    await view.planWithAi.click();
    await view.review.getByText("Required work fits while capacity stays protected").waitFor();
    assert.equal(await view.engine(), "ai");
    assert.equal(await view.review.getByText(AI, { exact: true }).count(), 1);
    assert.equal(planRequests(app).length, 1);

    // Editing the week replans locally and asks for nothing.
    await replanFromTaskEditor(page);
    await app.idle();
    assert.equal(await view.engine(), "local");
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

test("after the saved week fails to load, Plan with AI still answers, and nothing is saved", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(validSchedule(lastWeekSent(app))));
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
    await view.review.getByText("Required work fits while capacity stays protected").waitFor();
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

test("while another AI plan is prepared, the current AI plan and its review score stay on screen", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The second plan repeats the first, which the route turns down for an
  // alternative request; the test looks only at the wait before that.
  const fetchStub = stubFetch(async (_call, index) => {
    if (index > 0) await held;
    return claudeReply(validSchedule(lastWeekSent(app)));
  });
  try {
    app = await openApp();
    const { page } = app;
    const view = planner(page);

    await view.planWithAi.click();
    await view.review.getByText("Required work fits while capacity stays protected").waitFor();
    const score = view.review.getByText(/^Quality \d+$/);
    const scoreBefore = await score.textContent();
    const blocksBefore = await page.getByRole("button", { name: /, .* task$/ }).count();

    await view.tryAnother.click();
    await view.review.getByText("Preparing AI proposal", { exact: true }).waitFor();
    await view.review.getByRole("status").getByText(/generating the schedule/).waitFor();
    assert.equal(await view.engine(), "ai");
    assert.equal(await score.count(), 1, "the review score of the current AI plan stays");
    assert.equal(await score.textContent(), scoreBefore);
    assert.equal(await page.getByRole("button", { name: /, .* task$/ }).count(), blocksBefore);
    assert.equal(planRequests(app).length, 2);

    release();
    await view.review.getByText("Preparing AI proposal", { exact: true }).waitFor({ state: "detached" });
    await app.idle();
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});
