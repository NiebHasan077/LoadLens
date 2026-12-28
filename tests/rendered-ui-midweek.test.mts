import assert from "node:assert/strict";
import test from "node:test";
import type { PlannerWeek } from "../lib/loadlens/planner-week.ts";
import { minutesOf } from "../lib/loadlens/scheduling-helpers.ts";
import type { FixedEvent, FlexibleTask, Plan } from "../lib/loadlens/types.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { type OpenApp, openApp, speedUpIntervals } from "./helpers/browser-app.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";
import { answerToPage, planRequests } from "./helpers/schedule-reply.ts";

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

/** A number above the week grid, with the note under it. */
async function metric(app: OpenApp, label: string) {
  const card = app.page.getByRole("region", { name: "Planning metrics" }).locator("article").filter({ hasText: label });
  return [await card.locator("strong").innerText(), await card.locator("small").innerText()];
}

test("a task added on Wednesday is planned from then on, and the work that has started stays", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const dialog = page.getByRole("dialog");
    const before = savedWeek(WEEK);
    await openSavedWeek(app, before, WEDNESDAY);

    // Free slots start after now, and so does the task form. The rest of Wednesday is full until 9 PM.
    const slots = (day: number) => planner.locator(".day-track").nth(day).locator(".weekly-slot-button");
    assert.deepEqual([await slots(0).count(), await slots(1).count()], [0, 0]);
    assert.equal(await slots(2).first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 9:00 PM");
    await planner.getByRole("button", { name: "+ Add task" }).click();
    const start = dialog.getByLabel("Earliest start");
    assert.equal(await start.inputValue(), "2026-12-23T15:15");

    await dialog.getByLabel("Task name").fill("Lab report");
    await start.fill("2026-12-21T08:00");
    await dialog.getByLabel("Duration (minutes)").fill("360");
    await dialog.getByRole("button", { name: "Confirm task and replan" }).click();
    await planner.getByRole("button", { name: /^Lab report, .* task$/ }).first().waitFor();
    await planner.getByText("Work that has started stays where it is and counts as done").waitFor();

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

test("work that was not done is planned again, until the student takes that back", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const [first] = savedWeek(WEEK).tasks;
    const essay: FlexibleTask = {
      ...first, id: "essay", title: "Essay", estimatedMinutes: 240, deadlineAt: "2027-01-15T17:00:00-06:00",
    };
    // The AI made this plan, which the student would lose if Undo only planned the week again.
    const planned = savedWeek(WEEK, { tasks: [essay] });
    const before = { ...planned, planSource: "claude" as const, localPlan: planned.plan };
    await openSavedWeek(app, before, WEDNESDAY);
    const essays = planner.getByRole("button", { name: /^Essay, / });
    const names = () => essays.evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")));
    assert.deepEqual(await names(), [
      "Essay, Monday, 12:45 PM to 2:00 PM, counts as done, must task",
      "Essay, Tuesday, 2:45 PM to 4:30 PM, counts as done, must task",
      "Essay, Saturday, 9:00 AM to 10:00 AM, must task",
    ]);
    assert.equal(await essays.first().innerText(), "✓ Essay\n12:45 PM");

    const dialog = page.getByRole("dialog");
    const skipFirst = async () => {
      await essays.first().click();
      await dialog.getByText("Monday, 12:45 PM to 2:00 PM: LoadLens counts this block as done, because its time has started.").waitFor();
      await dialog.getByRole("button", { name: "I did not do it" }).click();
      await dialog.waitFor({ state: "detached" });
    };
    await skipFirst();
    const notice = planner.getByRole("status").getByText("LoadLens no longer counts 1h 15m of Essay as done.");
    await notice.waitFor();
    const { plan, planSource } = await lastSavedWeek(app);
    assert.deepEqual(blocks(plan, null, WEDNESDAY), blocks(before.plan, null, WEDNESDAY).slice(1));
    assert.deepEqual([planSource, plan.metrics.scheduledMinutes, plan.unscheduled], ["deterministic", 240, []]);

    // The block is gone with its button, so the focus is where the student can take this back.
    const undo = planner.getByRole("button", { name: "Undo", exact: true });
    assert.ok(await undo.evaluate((button) => button === document.activeElement));
    await undo.click();
    await notice.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), before);
    await planner.getByText("AI-generated · constraints validated").first().waitFor();

    // It lasts until the next change, and what the student said stays after a reload.
    await skipFirst();
    await notice.waitFor();
    await planner.getByLabel("Preferred work rhythm").selectOption("early-bird");
    await notice.waitFor({ state: "detached" });
    await app.idle();
    await page.reload();
    await essays.first().waitFor();
    assert.deepEqual(
      (await names()).filter((name) => name?.includes("counts as done")),
      ["Essay, Tuesday, 2:45 PM to 4:30 PM, counts as done, must task"],
    );
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a student can say how much of a block they did, and the rest is planned again", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const dialog = page.getByRole("dialog");
    const [first] = savedWeek(WEEK).tasks;
    const task = (id: string, title: string, estimatedMinutes: number): FlexibleTask => ({
      ...first, id, title, estimatedMinutes, deadlineAt: "2027-01-15T17:00:00-06:00", splitting: { allowed: false },
    });
    // The essay is planned for Monday, 4:30 PM to 6:30 PM, and the quiz for Tuesday.
    const before = savedWeek(WEEK, { tasks: [task("essay", "Essay", 120), task("quiz", "Quiz", 15)] });
    const [essay, quiz] = blocks(before.plan, null, null);
    assert.equal(essay, "essay 2026-12-21T22:30:00.000Z to 2026-12-22T00:30:00.000Z");
    const block = (title: string) => planner.getByRole("button", { name: new RegExp(`^${title}, .*, counts as done, `) });
    const part = dialog.getByLabel("I did only");
    const parts = () => part.locator("option").allInnerTexts();
    const rest = dialog.getByRole("button", { name: /^Plan the other / });

    // While the essay is running, no more of it can be done than the time that has passed.
    await openSavedWeek(app, before, "2026-12-21T17:05:00-06:00");
    await block("Essay").click();
    assert.deepEqual(await parts(), ["a part of it", "15m of it", "30m of it", "45m of it"]);
    await page.keyboard.press("Escape");

    await openSavedWeek(app, before, WEDNESDAY);
    // A quarter hour has no part to choose.
    await block("Quiz").click();
    await dialog.getByRole("button", { name: "I did not do it" }).waitFor();
    assert.equal(await part.count(), 0);
    await page.keyboard.press("Escape");

    await block("Essay").click();
    assert.deepEqual((await parts()).slice(-2), ["1h 30m of it", "1h 45m of it"]);
    assert.equal(await rest.count(), 0);
    await part.selectOption("30m of it");
    await dialog.getByRole("button", { name: "Plan the other 1h 30m again" }).click();
    await dialog.waitFor({ state: "detached" });
    const notice = planner.getByRole("status").getByText("LoadLens no longer counts 1h 30m of Essay as done.");
    await notice.waitFor();
    const { plan } = await lastSavedWeek(app);
    assert.deepEqual(blocks(plan, null, WEDNESDAY), [
      "essay 2026-12-21T22:30:00.000Z to 2026-12-21T23:00:00.000Z",
      quiz,
    ]);
    const again = plan.blocks.filter((planned) => planned.taskId === "essay" && Date.parse(planned.startAt) > Date.parse(WEDNESDAY));
    assert.deepEqual([minutesOf(again), plan.unscheduled], [90, []]);

    await planner.getByRole("button", { name: "Undo", exact: true }).click();
    await notice.waitFor({ state: "detached" });
    assert.deepEqual((await lastSavedWeek(app)).plan, before.plan);
    await planner.getByRole("button", { name: "Essay, Monday, 4:30 PM to 6:30 PM, counts as done, must task" }).waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("an event on top of a block in progress is named, and one press lets the work end for it", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const before = savedWeek(WEEK);
    const call: FixedEvent = {
      ...before.coreFixedEvents[0],
      id: "call",
      title: "Advisor call",
      startAt: "2026-12-23T18:00:00-06:00",
      endAt: "2026-12-23T18:30:00-06:00",
    };
    // At 5:10 PM the exam study is running, until 6:30 PM.
    await openSavedWeek(app, { ...before, coreFixedEvents: [...before.coreFixedEvents, call] }, "2026-12-23T17:10:00-06:00");
    const named = planner.locator(".tradeoffs-review-card article")
      .filter({ hasText: "Advisor call and Study for Database Systems exam overlap" });
    assert.match(
      await named.innerText(),
      /Wednesday, 6:00 PM to 6:30 PM\. The work has started, so LoadLens leaves it where it is\./,
    );
    await named.getByRole("button", { name: "Edit Advisor call" }).click();
    await page.getByRole("dialog", { name: "Edit calendar event" }).getByRole("button", { name: "Close editor" }).click();
    await named.getByRole("button", { name: "End the work at 6:00 PM" }).click();
    await named.waitFor({ state: "detached" });
    await planner.getByText("LoadLens no longer counts 30m of Study for Database Systems exam as done.").waitFor();
    // The half hour is planned again that evening, before the exam on Thursday morning.
    const { plan } = await lastSavedWeek(app);
    const cutShort = plan.blocks.find((block) => Date.parse(block.endAt) === Date.parse(call.startAt));
    assert.equal(cutShort?.taskId, "db-exam-study");
    assert.deepEqual([plan.metrics.scheduledMinutes, plan.unscheduled], [before.plan.metrics.scheduledMinutes, []]);

    await planner.getByRole("button", { name: "Undo", exact: true }).click();
    await named.waitFor();
    assert.deepEqual((await lastSavedWeek(app)).plan, before.plan);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Plan with AI on Wednesday sends only what is left, and the AI plan keeps the work that has started", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  // The groceries move from noon to 3 PM.
  const moves = { "2026-12-26T12:00:00-06:00": "2026-12-26T15:00:00-06:00" };
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app, moves)));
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

    // The AI plan is held against a local plan of the same moment, so work that
    // had started has not moved. The same holds later, when more has started.
    const compared = `This is the AI plan. 1 of ${aiPlan.blocks.length} blocks starts at another time than in the local plan.`;
    const marker = page.getByTestId("ai-plan-marker").getByRole("status");
    assert.equal(await marker.innerText(), compared);
    await openSavedWeek(app, await lastSavedWeek(app), "2026-12-26T16:00:00-06:00");
    assert.equal(await marker.innerText(), compared);
    await planner.getByRole("button", { name: /^Groceries, Saturday, 3:00 PM to 4:30 PM, moved from Sat 12:00 PM, / }).waitFor();
    await openSavedWeek(app, await lastSavedWeek(app), now);

    // Another AI plan has to differ only in what can still move. The stub
    // repeats itself, so the route turns it down and the AI plan stays.
    await planner.getByRole("button", { name: "Try another AI plan", exact: true }).click();
    await marker.getByText("The AI could not make a plan this time").waitFor();
    const second = planRequests(app)[1];
    assert.deepEqual(
      second.previousPlanBlocks.map((block) => `${block.taskId} ${block.startAt} to ${block.endAt}`),
      blocks(aiPlan, running, null),
    );
    assert.deepEqual((await lastSavedWeek(app)).plan, aiPlan);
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
    await app.page.getByText("No work is left that still fits the week, so there is nothing for AI to plan.").waitFor();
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
    citedItemIds: [],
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

    await planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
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
    await speedUpIntervals(app);
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    const slots = planner.locator(".day-track").nth(2).locator(".weekly-slot-button");
    assert.equal(await slots.first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 3:30 PM");

    await app.setTime("2026-12-23T19:31:00-06:00");
    await planner.getByRole("button", { name: "Add a flexible task on Wednesday at 7:30 PM" }).waitFor({ state: "detached" });
    assert.equal(await slots.first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 8:00 PM");
    await planner.getByRole("button", { name: "+ Add task" }).click();
    assert.equal(await page.getByRole("dialog").getByLabel("Earliest start").inputValue(), "2026-12-23T19:45");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the week's numbers cover what is still ahead and move on with the clock, which saves nothing", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const card = page.getByTestId("weekly-contextual-coach-card");
    const before = savedWeek(WEEK);
    // Before the week begins the numbers are those of the whole week.
    await openSavedWeek(app, before, BEFORE);
    assert.deepEqual(await metric(app, "Weekly breathing room"), ["12h 45m", "20% intentionally left open for delays"]);
    assert.deepEqual(
      await metric(app, "Workload balance gap"),
      ["2h 30m", "Between the heaviest and lightest planned days · peak 4h"],
    );
    await card.getByText("Tuesday is carrying the week.").waitFor();

    await speedUpIntervals(app);
    await openSavedWeek(app, before, WEDNESDAY);
    assert.deepEqual(
      await metric(app, "Weekly breathing room"),
      ["9h 15m", "20% of the time still ahead, left open for delays"],
    );
    assert.deepEqual(
      await metric(app, "Workload balance gap"),
      ["2h 30m", "Between the heaviest and lightest days from today on · peak 4h"],
    );
    // Work that has started still counts as placed.
    assert.deepEqual(await metric(app, "Flexible work placed"), ["18h 30m", "Across confirmed tasks"]);
    await card.getByText("Thursday is carrying the rest of the week.").waitFor();
    const status = planner.locator(".status-panel");
    const review = page.getByTestId("plan-review-card");
    assert.match(await status.innerText(), /\n1 block is outside 9 AM to 8 PM\.$/);
    assert.match(await review.innerText(), /Flexible-work peak 4h; daily spread 2h 30m/);
    const saves = () => app.requests.filter((request) => request.method === "PUT").length;
    const savesOnWednesday = saves();

    // By Friday noon the heavy days are over, and the rest of the week is even.
    await app.setTime("2026-12-25T12:00:00-06:00");
    await card.getByText("Your week keeps some room to breathe.").waitFor();
    assert.equal((await metric(app, "Weekly breathing room"))[0], "6h");
    assert.deepEqual(
      await metric(app, "Workload balance gap"),
      ["30m", "Between the heaviest and lightest days from today on · peak 2h"],
    );
    assert.match(await status.innerText(), /Feasible\n\n.*protected capacity\.$/);
    assert.match(await review.innerText(), /Flexible-work peak 2h; daily spread 30m/);
    const { plan } = await lastSavedWeek(app);
    assert.equal(saves(), savesOnWednesday);
    assert.deepEqual(plan, before.plan);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("what is over no longer counts against the plan: a clash, and work outside the chosen rhythm", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const review = page.getByTestId("plan-review-card");
    const dentist: FixedEvent = {
      ...savedWeek(WEEK).coreFixedEvents[0],
      id: "dentist",
      title: "Dentist",
      startAt: "2026-12-21T09:30:00-06:00",
      endAt: "2026-12-21T10:30:00-06:00",
    };
    await speedUpIntervals(app);
    await openSavedWeek(app, savedWeek(WEEK, { extraEvents: [dentist] }), BEFORE);
    await planner.locator(".status-panel").getByText("Needs a change").waitFor();
    await review.getByText("Change or delete one of the events that overlap").waitFor();

    await app.setTime(WEDNESDAY);
    await planner.locator(".status-panel").getByText("Feasible", { exact: true }).waitFor();
    await review.getByText("The local scheduler built this plan.").waitFor();

    await planner.getByLabel("Preferred work rhythm").selectOption("early-bird");
    await planner.getByText("4 blocks fall outside this rhythm").waitFor();
    await app.setTime("2026-12-26T12:00:00-06:00");
    await planner.getByText("1 block falls outside this rhythm").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a Coach change in the middle of the week starts from the numbers on the screen, and stays valid while it waits", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    type: "change_proposal",
    message: "Delete the groceries.",
    citedFactIds: [],
    citedItemIds: [],
    operation: "delete",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: [],
  }));
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const planner = page.getByTestId("weekly-planner");
    const before = savedWeek(WEEK);
    await speedUpIntervals(app);
    await openSavedWeek(app, before, WEDNESDAY);
    await planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    await drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill("Delete the groceries.");
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    const proposal = page.getByRole("group", { name: "Proposal actions" });
    await proposal.waitFor();
    const effects = await drawer.locator(".coach-impact-list span").allTextContents();
    const effect = (label: string) => effects.find((text) => text.startsWith(label));
    // The change leaves the breathing room as it is, so it is no effect of it.
    assert.deepEqual([(await metric(app, "Weekly breathing room"))[0], effect("Weekly breathing room")], ["9h 15m", undefined]);
    assert.deepEqual(
      [(await metric(app, "Workload balance gap"))[0], effect("Workload balance gap")],
      ["2h 30m", "Workload balance gap2h 30m → 3h"],
    );

    // The numbers move on while the student reads the proposal.
    const later = "2026-12-23T17:31:00-06:00";
    await app.setTime(later);
    await planner.getByRole("region", { name: "Planning metrics" }).getByText("9h", { exact: true }).waitFor();
    await proposal.getByRole("button", { name: "Apply", exact: true }).click();
    await planner.getByRole("button", { name: /^Groceries/ }).first().waitFor({ state: "detached" });
    const { plan, tasks } = await lastSavedWeek(app);
    assert.deepEqual(tasks, before.tasks.filter((task) => task.id !== "groceries"));
    assert.deepEqual(blocks(plan, null, later), blocks(before.plan, null, later));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});
