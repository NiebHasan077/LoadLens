import assert from "node:assert/strict";
import test from "node:test";
import type { AiPlanRequestBody } from "../lib/loadlens/ai-plan-request.ts";
import type { PlannerWeek } from "../lib/loadlens/planner-week.ts";
import type { FlexibleTask, Plan } from "../lib/loadlens/types.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { type OpenApp, openApp } from "./helpers/browser-app.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";
import { validSchedule } from "./helpers/schedule-reply.ts";

// These tests open a week in the built app that was planned before it began
// and is now half over, so run `pnpm build` first.

// The demo week moved to December 21 to 27, 2026, in Chicago. By Wednesday
// afternoon the Algorithms problem set is done, and the exam study has begun.
const WEEK: PlannerWeek = { dates: weekDates("2026-12-21"), timeZone: "America/Chicago" };
const BEFORE = "2026-12-21T06:30:00-06:00";
const WEDNESDAY = "2026-12-23T15:07:00-06:00";

function blocks(plan: Plan, from: string | null, to: string | null) {
  return plan.blocks
    .filter((block) => (!from || Date.parse(block.startAt) >= Date.parse(from)) && (!to || Date.parse(block.startAt) < Date.parse(to)))
    .map((block) => `${block.taskId} ${block.startAt} to ${block.endAt}`);
}

function planRequests(app: OpenApp | null) {
  assert.ok(app, "the provider was called before the app opened");
  return app.requests
    .filter((request) => request.method === "POST" && request.path === "/api/claude/plan-proposal")
    .map((request) => JSON.parse(request.body) as AiPlanRequestBody);
}

test("a task added on Wednesday is planned from then on, and the work that has started stays", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const dialog = page.getByRole("dialog");
    const before = savedWeek(WEEK);
    await openSavedWeek(app, before, WEDNESDAY);

    // Free slots start after now, and so does the task form.
    const slots = (day: number) => planner.locator(".day-track").nth(day).locator(".weekly-slot-button");
    assert.deepEqual([await slots(0).count(), await slots(1).count()], [0, 0]);
    assert.equal(await slots(2).first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 3:30 PM");
    await planner.getByRole("button", { name: "+ Add task" }).click();
    const start = dialog.getByLabel("Earliest start");
    assert.equal(await start.inputValue(), "2026-12-23T15:15");

    await dialog.getByLabel("Task name").fill("Lab report");
    await start.fill("2026-12-21T08:00");
    await dialog.getByLabel("Duration (minutes)").fill("360");
    await dialog.getByRole("button", { name: "Confirm task and replan" }).click();
    await planner.getByRole("button", { name: /^Lab report, .* task$/ }).first().waitFor();
    await planner.getByText("Work that has started stays where it was and counts as done").waitFor();

    const { plan, tasks } = await lastSavedWeek(app);
    assert.deepEqual(blocks(plan, null, WEDNESDAY), blocks(before.plan, null, WEDNESDAY));
    assert.equal(blocks(plan, null, WEDNESDAY).length, 4);
    const report = tasks.find((task) => task.title === "Lab report");
    const planned = plan.blocks.filter((block) => block.taskId === report?.id);
    assert.equal(planned.reduce((sum, block) => sum + (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000, 0), 360);
    assert.ok(planned.every((block) => Date.parse(block.startAt) >= Date.parse(WEDNESDAY)));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Plan with AI on Wednesday sends only what is left, and the AI plan keeps the work that has started", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(validSchedule(planRequests(app).at(-1)!.input)));
  try {
    app = await openApp({ now: BEFORE });
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const before = savedWeek(WEEK);
    // At 5:10 PM the second block of exam study is running; it ends at 6:30 PM.
    const now = "2026-12-23T17:10:00-06:00";
    const running = "2026-12-23T18:30:00-06:00";
    await openSavedWeek(app, before, now);

    await planner.getByRole("button", { name: "Plan with AI", exact: true }).click();
    await planner.getByText("AI-generated · constraints validated").first().waitFor();
    const [first] = planRequests(app);
    assert.equal(first.input.settings.horizonStartAt, running);
    assert.deepEqual(
      first.input.tasks.map((task) => [task.id, task.estimatedMinutes]),
      [["db-exam-study", 120], ["ta-grading", 240], ["groceries", 90], ["portfolio", 120]],
    );
    assert.ok(first.input.fixedEvents.every((event) => Date.parse(event.endAt) > Date.parse(running)));
    assert.deepEqual(first.previousPlanBlocks, []);
    const aiPlan = (await lastSavedWeek(app)).plan;
    assert.deepEqual(blocks(aiPlan, null, now), blocks(before.plan, null, now));
    assert.equal(aiPlan.metrics.scheduledMinutes, before.plan.metrics.scheduledMinutes);

    // Another AI plan has to differ only in what can still move. The stub
    // repeats itself, so the route turns it down and the local plan is shown.
    await planner.getByRole("button", { name: "Try another AI plan", exact: true }).click();
    await planner.getByText("LoadLens is showing the validated local plan").waitFor();
    const second = planRequests(app)[1];
    assert.deepEqual(
      second.previousPlanBlocks.map((block) => `${block.taskId} ${block.startAt} to ${block.endAt}`),
      blocks(aiPlan, running, null),
    );
    assert.deepEqual(blocks((await lastSavedWeek(app)).plan, null, now), blocks(before.plan, null, now));
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("no AI request is spent when nothing is left to plan, or nothing left fits", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({}));
  const app = await openApp({ now: BEFORE });
  try {
    const planWithAi = app.page.getByRole("button", { name: "Plan with AI", exact: true });
    const reading: FlexibleTask = {
      ...savedWeek(WEEK).tasks[0],
      id: "reading",
      title: "Reading",
      deadlineAt: "2026-12-22T22:00:00-06:00",
      estimatedMinutes: 120,
      priority: "should",
    };
    // All of the week's work has been done.
    await openSavedWeek(app, savedWeek(WEEK, { tasks: [reading] }), WEDNESDAY);
    assert.ok(await planWithAi.isDisabled());

    // The reading took longer than planned, and its deadline has passed.
    const week = savedWeek(WEEK, { tasks: [reading] });
    await openSavedWeek(app, { ...week, tasks: [{ ...reading, estimatedMinutes: 180 }] }, WEDNESDAY);
    await planWithAi.click();
    await app.page.getByText("No work is left that still fits this week, so there is nothing for AI to plan.").waitFor();
    await app.idle();
    assert.deepEqual([planRequests(app).length, fetchStub.calls.length], [0, 0]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("Undo brings back the started work of a task that the Coach deleted", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    type: "change_proposal",
    message: "Delete the exam study.",
    citedFactIds: [],
    operation: "delete",
    itemKind: "flexible-task",
    targetId: "db-exam-study",
    changes: [],
  }));
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const before = savedWeek(WEEK);
    await openSavedWeek(app, before, WEDNESDAY);
    const study = (day: number) =>
      planner.locator(".day-track").nth(day).getByRole("button", { name: /^Study for Database Systems exam, .* task$/ });
    assert.equal(await study(1).count(), 1);

    await planner.getByRole("button", { name: "Ask LoadLens", exact: true }).filter({ hasText: "✦" }).click();
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    await drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill("Delete Study for Database Systems exam.");
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    await page.getByRole("group", { name: "Proposal actions" }).getByRole("button", { name: "Apply", exact: true }).click();
    await study(1).waitFor({ state: "detached" });
    const deleted = (await lastSavedWeek(app)).plan;
    assert.deepEqual(
      blocks(deleted, null, WEDNESDAY),
      blocks(before.plan, null, WEDNESDAY).filter((block) => !block.startsWith("db-exam-study")),
    );

    await drawer.getByRole("button", { name: "↶ Undo last change" }).click();
    await study(1).waitFor();
    const undone = await lastSavedWeek(app);
    assert.deepEqual(undone.tasks, before.tasks);
    assert.deepEqual(blocks(undone.plan, null, WEDNESDAY), blocks(before.plan, null, WEDNESDAY));
    assert.deepEqual(undone.plan.unscheduled, []);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the free slots and the task form move on while the page stays open", async () => {
  const app = await openApp({ start: "new", now: WEDNESDAY });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    // The page's intervals pass a hundred times faster.
    await page.addInitScript(() => {
      const interval = window.setInterval.bind(window);
      Reflect.set(window, "setInterval", (run: () => void, ms: number) => interval(run, ms / 100));
    });
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    const slots = planner.locator(".day-track").nth(2).locator(".weekly-slot-button");
    assert.equal(await slots.first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 3:30 PM");

    await page.clock.setFixedTime("2026-12-23T19:31:00-06:00");
    await planner.getByRole("button", { name: "Add a flexible task on Wednesday at 7:30 PM" }).waitFor({ state: "detached" });
    assert.equal(await slots.first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 8:00 PM");
    await planner.getByRole("button", { name: "+ Add task" }).click();
    assert.equal(await page.getByRole("dialog").getByLabel("Earliest start").inputValue(), "2026-12-23T19:45");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
