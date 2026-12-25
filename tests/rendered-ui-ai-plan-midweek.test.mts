import assert from "node:assert/strict";
import test from "node:test";
import type { Plan } from "../lib/loadlens/types.ts";
import { toZonedIso } from "../lib/loadlens/zoned-time.ts";
import { eventually, openApp, type OpenApp } from "./helpers/browser-app.ts";
import {
  at,
  DECEMBER_WEEK,
  FRIDAY,
  MONDAY,
  SATURDAY,
  saved,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";
import { claudeReply, holdBack, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek } from "./helpers/saved-week.ts";
import { answerToPage, planRequests } from "./helpers/schedule-reply.ts";

// An AI plan that a student asks for in the middle of a week that they planned
// before it began. These tests drive the built app, so run `pnpm build` first.

const BEFORE = at(MONDAY, "07:00");

/** Each block as its task and its local start, such as "Essay 24T19:00". */
function starts({ blocks }: Plan) {
  return blocks.map(({ startAt, taskId }) =>
    `${taskId} ${toZonedIso(startAt, DECEMBER_WEEK.timeZone).slice(8, 16)}`);
}

test("the AI plan is held against the plan that was on screen, which Use the local plan brings back", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch((_call, index) =>
    claudeReply(answerToPage(app, index === 0 ? {} : { [at(FRIDAY, "19:00")]: at(FRIDAY, "15:00") })));
  try {
    app = await openApp({ now: BEFORE, start: "new" });
    const { page } = app;
    const marker = page.getByTestId("ai-plan-marker");
    const status = marker.getByRole("status");
    // By Tuesday afternoon the local scheduler would spread what is left in another way.
    const before = saved(week([
      task("Project", 300, { priority: "should", deadlineAt: at(SATURDAY, "20:00") }),
      task("Essay", 240, { deadlineAt: at(THURSDAY, "20:00") }),
      task("Reading", 300, { priority: "should", deadlineAt: at(FRIDAY, "20:00") }),
    ]));
    const now = at(TUESDAY, "13:05");
    await openSavedWeek(app, before, now);

    // The AI leaves every block where the calendar has it, so it has moved nothing.
    await page.getByRole("button", { name: "Plan with AI", exact: true }).click();
    await status.getByText("This is the AI plan.").waitFor();
    assert.equal(
      await status.innerText(),
      "This is the AI plan. Every block starts at the same time as in the local plan.",
    );
    assert.deepEqual(starts((await lastSavedWeek(app)).plan), starts(before.plan));

    // Another AI plan is held against that same plan, also after a reload.
    await page.getByRole("button", { name: "Try another AI plan", exact: true }).click();
    await status.getByText("1 of 11 blocks starts at another time").waitFor();
    await openSavedWeek(app, await lastSavedWeek(app), now);
    assert.equal(
      await status.innerText(),
      "This is the AI plan. 1 of 11 blocks starts at another time than in the local plan.",
    );
    await marker.getByRole("button", { name: "Use the local plan" }).click();
    assert.equal(
      await status.innerText(),
      "You are back on the local plan. Choose Plan with AI to see an AI plan again.",
    );
    const after = await lastSavedWeek(app);
    assert.deepEqual([after.plan, after.planSource], [before.plan, "deterministic"]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("an AI plan from before LoadLens kept the local plan is held against a new one", async () => {
  const before = twoHours();
  // The essay has moved to Friday.
  const [essay, reading] = before.plan.blocks;
  const plan = { ...before.plan, blocks: [reading, { ...essay, startAt: at(FRIDAY, "09:00"), endAt: at(FRIDAY, "10:00") }] };
  const app = await openApp({ now: BEFORE, start: "new" });
  try {
    const marker = app.page.getByTestId("ai-plan-marker");
    await openSavedWeek(app, { ...before, plan, planSource: "claude" }, at(WEDNESDAY, "15:00"));
    await marker.getByText("1 of 2 blocks starts at another time").waitFor();
    await marker.getByRole("button", { name: "Use the local plan" }).click();
    assert.equal(
      await marker.getByRole("status").innerText(),
      "You are back on the local plan. Choose Plan with AI to see an AI plan again.",
    );
    assert.deepEqual(starts((await lastSavedWeek(app)).plan), starts(before.plan));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

/** An hour of essay on Wednesday at 3:15 PM, and one of reading on Thursday at 9 AM. */
function twoHours() {
  const window = { earliestStartAt: at(WEDNESDAY, "15:15"), deadlineAt: at(FRIDAY, "20:00") };
  const planned = saved(week([task("Essay", 60, window), task("Reading", 60, window)]));
  assert.deepEqual(starts(planned.plan), ["Essay 23T15:15", "Reading 24T09:00"]);
  return planned;
}

const SWAPPED = {
  [at(WEDNESDAY, "15:15")]: at(THURSDAY, "09:00"),
  [at(THURSDAY, "09:00")]: at(WEDNESDAY, "15:15"),
};

test("work that begins while the AI plans is not the AI's to move", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const { held, release } = holdBack();
  const fetchStub = stubFetch(async () => {
    await held;
    return claudeReply(answerToPage(app, { [at(THURSDAY, "09:00")]: at(THURSDAY, "14:00") }));
  });
  try {
    app = await openApp({ now: BEFORE, start: "new" });
    const { page } = app;
    await openSavedWeek(app, twoHours(), at(WEDNESDAY, "15:14"));

    await page.getByRole("button", { name: "Plan with AI", exact: true }).click();
    await eventually(() => fetchStub.calls.length === 1, "the model was not asked");
    const [{ input }] = planRequests(app);
    assert.deepEqual(input.tasks.map(({ id }) => id), ["Reading"]);
    assert.equal(input.settings.horizonStartAt, at(WEDNESDAY, "16:15"));

    await app.setTime(at(WEDNESDAY, "15:16"));
    release();
    await page.getByTestId("ai-plan-marker").getByText("1 of 2 blocks starts at another time").waitFor();
    assert.deepEqual(starts((await lastSavedWeek(app)).plan), ["Essay 23T15:15", "Reading 24T14:00"]);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("an AI plan that comes after other work has started is not used, and the page says why", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const { held, release } = holdBack();
  const fetchStub = stubFetch(async (_call, index) => {
    if (index === 0) await held;
    return claudeReply(answerToPage(app, index === 0 ? SWAPPED : {}));
  });
  try {
    app = await openApp({ now: BEFORE, start: "new" });
    const { page } = app;
    const status = page.getByTestId("ai-plan-marker").getByRole("status");
    const planWithAi = page.getByRole("button", { name: "Plan with AI", exact: true });
    const before = twoHours();
    await openSavedWeek(app, before, at(WEDNESDAY, "15:00"));
    await planWithAi.click();
    await eventually(() => fetchStub.calls.length === 1, "the model was not asked");

    // The computer slept, and the essay has begun by the time that the answer is here.
    await app.setTime(at(WEDNESDAY, "15:20"));
    release();
    await status.getByText("LoadLens did not use it").waitFor();
    assert.equal(
      await status.innerText(),
      "Work in your plan has started since you asked for this AI plan, so LoadLens did not use it. Choose Plan with AI to ask again.",
    );
    const after = await lastSavedWeek(app);
    assert.deepEqual([after.plan, after.planSource], [before.plan, "deterministic"]);

    // Asking again leaves the essay out.
    await planWithAi.click();
    await status.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(planRequests(app)[1].input.tasks.map(({ id }) => id), ["Reading"]);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("once other work has started in the AI plan, Use the local plan plans what is left again and says so", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => claudeReply(answerToPage(app, SWAPPED)));
  try {
    app = await openApp({ now: BEFORE, start: "new" });
    const { page } = app;
    const marker = page.getByTestId("ai-plan-marker");
    await openSavedWeek(app, twoHours(), at(WEDNESDAY, "15:00"));
    await page.getByRole("button", { name: "Plan with AI", exact: true }).click();
    await marker.getByText("2 of 2 blocks start at another time").waitFor();

    // The reading has begun, and in the local plan it would have been the essay.
    await app.setTime(at(WEDNESDAY, "15:20"));
    await marker.getByRole("button", { name: "Use the local plan" }).click();
    assert.equal(
      await marker.getByRole("status").innerText(),
      "You have started work in the AI plan, so the local scheduler has planned what is left again. Choose Plan with AI to see an AI plan again.",
    );
    const { plan, planSource } = await lastSavedWeek(app);
    assert.equal(planSource, "deterministic");
    assert.deepEqual(starts(plan), ["Reading 23T15:15", "Essay 24T09:00"]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});
