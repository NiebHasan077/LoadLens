import assert from "node:assert/strict";
import test from "node:test";
import { newWeekAfter } from "../lib/loadlens/new-week.ts";
import type { WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import type { PlannerWeek } from "../lib/loadlens/planner-week.ts";
import { minutesOf } from "../lib/loadlens/scheduling-helpers.ts";
import { currentWeek } from "../lib/loadlens/starting-week.ts";
import type { FlexibleTask } from "../lib/loadlens/types.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { focusedName, type OpenApp, openApp, speedUpIntervals, waitUntilLoaded } from "./helpers/browser-app.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests open the built app after the end of the week that it saved, so
// run `pnpm build` first.

// The demo week moved to December 21 to 27, 2026, in Chicago.
const WEEK: PlannerWeek = { dates: weekDates("2026-12-21"), timeZone: "America/Chicago" };
const BEFORE = "2026-12-21T06:30:00-06:00";
const NEXT_WEDNESDAY = "2026-12-30T10:07:00-06:00";
const ENDED = "December 21–27 · America/Chicago";
const NEXT = "December 28 – January 3 · America/Chicago";

/** A task that the student entered, still due after the week. */
function task(id: string, title: string, changes: Partial<FlexibleTask> = {}): FlexibleTask {
  return {
    id,
    title,
    earliestStartAt: "2026-12-21T08:00:00-06:00",
    deadlineAt: "2027-01-08T17:00:00-06:00",
    estimatedMinutes: 60,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 60 },
    source: { kind: "manual", label: "Student confirmed" },
    estimateConfirmed: true,
    ...changes,
  };
}

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const notice = planner.getByRole("region", { name: "Your week of December 21–27 is over, so here is a new one to plan" });
  const countedAsDone = notice.getByRole("list", { name: /^Counted as done, since their planned time has passed/ });
  return {
    planner,
    dates: planner.locator(".intro-row .eyebrow"),
    ended: planner.getByRole("region", { name: "Go on to the new week when you are ready" }),
    startNewWeek: planner.getByRole("button", { name: "Start the new week" }),
    openCoach: () => planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click(),
    drawer: page.getByRole("dialog", { name: "LoadLens Coach" }),
    async askCoach(message: string) {
      await this.openCoach();
      await this.drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill(message);
      await this.drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    },
    notice,
    /** What the notice says of the week before, without the work that the student can take back. */
    lines: () => notice.getByRole("list").first().getByRole("listitem").allTextContents(),
    /** The work that the student can take back, as the notice names it. */
    countedAsDone: () => countedAsDone.getByRole("listitem").locator("> span").allTextContents(),
    /** The classes, work shifts and one-off events of each day in the week grid, with their times. */
    async events() {
      const days = await planner.locator(".day-track").evaluateAll((tracks) => tracks.map((track) =>
        [...track.querySelectorAll(".calendar-block:not(.task)")].map((block) => block.getAttribute("aria-label") ?? "")));
      // Meals and commutes make room for the events around them.
      return days.map((labels) => labels.filter((label) => !/^(Lunch|Dinner|Commute)/.test(label)));
    },
  };
}

function saves(app: OpenApp) {
  return app.requests.filter((request) => request.method === "PUT").length;
}

/** The week that follows `saved`, with what the card says about it, as JSON has it once it is saved. */
function weekAfter(saved: WeeklyPlannerSnapshot, now: string) {
  const { handover, week } = newWeekAfter(saved, Date.parse(now));
  return JSON.parse(JSON.stringify({ ...week, handover })) as WeeklyPlannerSnapshot;
}

test("a student who returns after their week finds the new one, with their classes and what is left to do", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const view = screen(app);
    const before = savedWeek(WEEK, {
      tasks: [
        ...savedWeek(WEEK).tasks,
        task("reading", "Reading for January"),
        task("term-paper", "Term paper", { estimatedMinutes: 360, earliestStartAt: "2026-12-28T08:00:00-06:00" }),
      ],
    });
    await openSavedWeek(app, before, BEFORE);
    assert.equal(await view.dates.textContent(), ENDED);
    assert.equal(await view.notice.count(), 0);
    const eventsBefore = await view.events();

    await openSavedWeek(app, before, NEXT_WEDNESDAY);
    assert.equal(await view.dates.textContent(), NEXT);
    assert.deepEqual(
      await view.planner.locator(".day-heading strong").allTextContents(),
      ["28", "29", "30", "31", "1", "2", "3"],
    );
    const lines = [
      "At their usual times: Data Structures, Algorithms, TA office hours, Database Systems, Human–Computer Interaction",
      "Still to do: Term paper",
      "Left behind, with no time before the deadline: HCI interface analysis",
      "Left behind, as events that happen once: Project team meeting, Database Systems exam, Research lab meeting, Community volunteering",
    ];
    assert.deepEqual(await view.lines(), lines);
    assert.deepEqual(await view.countedAsDone(), ["Reading for January, 1h"]);
    const oneOff = /^(Project team meeting|Database Systems exam|Research lab meeting|Community volunteering),/;
    assert.deepEqual(await view.events(), eventsBefore.map((day) => day.filter((label) => !oneOff.test(label))));
    assert.equal((await view.events()).flat().length, 10);
    assert.ok(await view.planner.getByRole("button", { name: /^Term paper, .* task$/ }).count() > 0);
    assert.equal(await view.planner.locator(".calendar-block.task").filter({ hasNotText: "Term paper" }).count(), 0);
    assert.equal(await view.ended.count(), 0);
    const { handover, ...begun } = weekAfter(before, NEXT_WEDNESDAY);
    assert.deepEqual(await lastSavedWeek(app), { ...begun, handover });

    // The new week is the saved one now, and what came along is still there to read.
    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await view.dates.textContent(), NEXT);
    assert.deepEqual(await view.lines(), lines);
    assert.deepEqual(await view.countedAsDone(), ["Reading for January, 1h"]);

    await view.notice.getByRole("button", { name: "Got it" }).click();
    await view.notice.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), begun);
    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await view.dates.textContent(), NEXT);
    assert.equal(await view.notice.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("work that the new week counts as done comes back once the student says so, until they take that back", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const view = screen(app);
    const whole = { estimatedMinutes: 120, splitting: { allowed: false } } as const;
    await openSavedWeek(app, savedWeek(WEEK, {
      tasks: [task("reading", "Reading", whole), task("essay", "Essay", { ...whole, deadlineAt: "2026-12-30T18:00:00-06:00" })],
    }), NEXT_WEDNESDAY);
    const undo = view.planner.getByRole("button", { name: "Undo", exact: true });
    const readings = view.planner.getByRole("button", { name: /^Reading, .* task$/ });
    assert.deepEqual(await view.countedAsDone(), ["Reading, 2h", "Essay, 2h"]);
    assert.equal(await readings.count(), 0);
    const [repeated, ...others] = await view.lines();
    const begun = await lastSavedWeek(app);
    assert.deepEqual(begun.tasks, []);

    // The student did half an hour of the reading.
    await view.notice.getByLabel("I did only: Reading").selectOption("30m of it");
    await view.notice.getByRole("button", { name: "Plan the other 1h 30m again: Reading" }).click();
    await view.planner.getByRole("status").getByText("LoadLens no longer counts 1h 30m of Reading as done.").waitFor();
    assert.deepEqual(await view.countedAsDone(), ["Reading, 30m", "Essay, 2h"]);
    assert.deepEqual(await view.lines(), [repeated, "Still to do: Reading", ...others]);
    await readings.first().waitFor();
    // What the student pressed is gone, so the focus is where they can take this back.
    assert.equal(await focusedName(page), "Undo");
    const partly = await lastSavedWeek(app);
    assert.deepEqual(partly.tasks.map(({ estimatedMinutes, id }) => [id, estimatedMinutes]), [["reading", 90]]);
    assert.equal(minutesOf(partly.plan.blocks), 90);
    assert.ok(partly.plan.blocks.every(({ startAt }) => Date.parse(startAt) >= Date.parse(NEXT_WEDNESDAY)));

    await undo.click();
    await readings.waitFor({ state: "detached" });
    assert.deepEqual([await view.countedAsDone(), await view.lines()], [["Reading, 2h", "Essay, 2h"], [repeated, ...others]]);
    assert.deepEqual(await lastSavedWeek(app), begun);

    // After a reload the student can still say it, and that they did none of it takes the row away.
    await page.reload();
    await waitUntilLoaded(page);
    await view.notice.getByRole("button", { name: "I did not do it: Reading" }).click();
    await readings.first().waitFor();
    assert.deepEqual(await view.countedAsDone(), ["Essay, 2h"]);
    assert.equal(minutesOf((await lastSavedWeek(app)).plan.blocks), 120);

    // A card that the student has closed stays closed, also when they take the change back.
    await view.notice.getByRole("button", { name: "Got it" }).click();
    await undo.click();
    await readings.waitFor({ state: "detached" });
    assert.equal(await view.notice.count(), 0);
    const { handover, ...after } = begun;
    assert.deepEqual(handover?.doneWork?.map(({ id }) => id), ["reading", "essay"]);
    assert.deepEqual(await lastSavedWeek(app), after);

    // The essay was due at 6 PM on Wednesday, so it is no question any more on Thursday.
    await openSavedWeek(app, begun, "2026-12-31T10:07:00-06:00");
    assert.deepEqual(await view.countedAsDone(), ["Reading, 2h"]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a new week from before LoadLens kept the work itself still names it", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const view = screen(app);
    const { handover, ...begun } = weekAfter(savedWeek(WEEK, { tasks: [task("reading", "Reading")] }), NEXT_WEDNESDAY);
    assert.ok(handover?.doneWork);
    const { doneWork, ...titles } = handover;
    assert.equal(doneWork.length, 1);
    await openSavedWeek(app, { ...begun, handover: titles }, NEXT_WEDNESDAY);
    await view.notice.getByText("Counted as done, since their planned time has passed: Reading").waitFor();
    assert.equal(await view.notice.getByRole("button", { name: /^I did not do it/ }).count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("an empty week that is over gives way to the new one without a notice", async () => {
  const wednesday = "2026-12-23T15:07:00-06:00";
  const app = await openApp({ start: "new", now: wednesday });
  try {
    const { page } = app;
    const view = screen(app);
    assert.equal(await view.dates.textContent(), ENDED);

    await openSavedWeek(app, currentWeek(Date.parse(wednesday), "America/Chicago"), NEXT_WEDNESDAY);
    await page.getByRole("button", { name: "Load demo week" }).waitFor();
    assert.equal(await view.dates.textContent(), NEXT);
    assert.equal(await view.planner.getByText("A new week", { exact: true }).count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a week that ends while the page is open stays, and saves nothing, until the student starts the new one", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const view = screen(app);
    // This one began with a week that the student had come back to, and they never closed the card about it.
    const { handover } = newWeekAfter(savedWeek({ ...WEEK, dates: weekDates("2026-12-14") }), Date.parse(BEFORE));
    const before = {
      ...savedWeek(WEEK, { tasks: [task("term-paper", "Term paper", { estimatedMinutes: 90 })] }),
      handover,
    };
    const card = view.planner.getByRole("region", { name: "Your week of December 14–20 is over, so here is a new one to plan" });
    await speedUpIntervals(app);
    await openSavedWeek(app, before, "2026-12-27T20:40:00-06:00");
    assert.equal(await view.ended.count(), 0);
    assert.equal(await card.count(), 1);
    const savesBefore = saves(app);
    const eventsBefore = await view.events();

    const now = "2026-12-27T20:50:00-06:00";
    await app.setTime(now);
    await view.ended.waitFor();
    assert.equal(await view.dates.textContent(), ENDED);
    assert.deepEqual(await view.events(), eventsBefore);
    assert.equal(await card.count(), 0, "a week that is over is called a new one");
    // An autosave would come 350 ms after a change.
    await new Promise((resolve) => setTimeout(resolve, 800));
    await app.idle();
    assert.equal(saves(app), savesBefore);

    await view.startNewWeek.click();
    await view.notice.waitFor();
    assert.equal(await view.dates.textContent(), NEXT);
    assert.equal(await view.ended.count(), 0);
    assert.deepEqual(await lastSavedWeek(app), weekAfter(before, now));
    assert.equal(saves(app), savesBefore + 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a student who comes back to the Course Planner finds their ended week waiting in the Weekly Planner", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const view = screen(app);
    const paper = task("term-paper", "Term paper", { earliestStartAt: "2026-12-28T08:00:00-06:00" });
    const before = savedWeek(WEEK, { tasks: [paper] });
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await openSavedWeek(app, before, NEXT_WEDNESDAY);
    assert.equal(await view.planner.count(), 0);
    // The Course Planner could not say what stayed behind, so nothing has yet.
    assert.deepEqual(await lastSavedWeek(app), JSON.parse(JSON.stringify(before)));

    await page.getByRole("button", { name: "Weekly planner", exact: true }).click();
    await view.ended.waitFor();
    assert.equal(await view.dates.textContent(), ENDED);
    assert.equal(await view.notice.count(), 0);
    await view.startNewWeek.click();
    await view.notice.waitFor();
    assert.equal(await view.dates.textContent(), NEXT);
    assert.deepEqual(await lastSavedWeek(app), weekAfter(before, NEXT_WEDNESDAY));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("once a week is over no AI request is spent on it, and a task or class added then waits for the new week", async () => {
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const view = screen(app);
    const form = page.getByRole("dialog", { name: "Add task and replan" });
    const taskParser = form.getByRole("button", { name: "Parse into editable fields" });
    await speedUpIntervals(app);
    await openSavedWeek(app, savedWeek(WEEK, { tasks: [] }), "2026-12-27T20:40:00-06:00");
    await view.planner.getByRole("button", { name: "+ Add task" }).click();
    assert.equal(await taskParser.count(), 1);

    await app.setTime("2026-12-27T21:05:00-06:00");
    await taskParser.waitFor({ state: "detached" });
    await form.getByText("This week is over. Give the task a later deadline").waitFor();
    // Without the AI part beside them, the fields take the whole width.
    const width = (part: string) => form.locator(part).evaluate((element) => element.getBoundingClientRect().width);
    assert.ok(await width(".task-fields") > 0.95 * await width(".task-composer"));
    await form.getByLabel("Task name").fill("Term paper");
    await form.getByLabel("Deadline").fill("2026-12-30T17:00");
    await form.getByRole("button", { name: "Confirm task and replan" }).click();
    await form.waitFor({ state: "detached" });

    await view.planner.getByRole("button", { name: "+ Add event" }).click();
    const eventForm = page.getByRole("dialog", { name: "Add events and replan" });
    await eventForm.getByText("This week is over. A class or work shift you add comes along").waitFor();
    await eventForm.getByLabel("Title").fill("Pottery class");
    await eventForm.getByLabel("Tue 22").check();
    await eventForm.getByLabel("Starts").fill("20:00");
    await eventForm.getByLabel("Ends").fill("21:00");
    await eventForm.getByRole("button", { name: "Add and replan" }).click();
    await eventForm.waitFor({ state: "detached" });

    await view.askCoach("Move the term paper to Monday.");
    await view.drawer.getByText("This week is over. Start the new week, then ask again.").waitFor();
    await view.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    assert.deepEqual(app.requests.filter((request) => request.path.startsWith("/api/claude/")), []);

    await view.startNewWeek.click();
    await view.notice.getByText("Still to do: Term paper").waitFor();
    await view.notice.getByText(/At their usual times:.* Pottery class/).waitFor();
    assert.ok(await view.planner.getByRole("button", { name: /^Term paper, .* task$/ }).count() > 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a new week drops the AI plan request and the Coach's Undo of the week before", async () => {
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
      citedItemIds: [],
      operation: "delete",
      itemKind: "flexible-task",
      targetId: "groceries",
      changes: [],
    });
  });
  const app = await openApp({ now: BEFORE });
  try {
    const { page } = app;
    const view = screen(app);
    const undo = page.getByRole("button", { name: "↶ Undo last change" });
    const planRequests = () =>
      app.requests.filter((request) => request.path === "/api/claude/plan-proposal").length;
    await speedUpIntervals(app);
    // Some of it fits on Sunday evening, and the rest needs the next week.
    const thesis = task("thesis", "Thesis", {
      earliestStartAt: "2026-12-27T17:00:00-06:00",
      estimatedMinutes: 600,
      priority: "should",
    });
    const groceries = task("groceries", "Groceries");
    await openSavedWeek(app, savedWeek(WEEK, { tasks: [thesis, groceries] }), "2026-12-27T16:40:00-06:00");

    await view.askCoach("Delete the groceries.");
    await page.getByRole("group", { name: "Proposal actions" }).getByRole("button", { name: "Apply", exact: true }).click();
    await undo.waitFor();
    await view.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    const before = await lastSavedWeek(app);
    assert.deepEqual(before.tasks.map((left) => left.id), ["thesis"]);

    await view.planner.getByRole("button", { name: "Plan with AI", exact: true }).click();
    const marker = page.getByTestId("ai-plan-marker").getByRole("status");
    await marker.getByText("An AI plan is on its way.").waitFor();
    const now = "2026-12-27T21:05:00-06:00";
    await app.setTime(now);
    await view.startNewWeek.click();
    await view.notice.waitFor();
    assert.match(await marker.innerText(), /^You changed what is on screen before the AI plan was ready/);
    await view.openCoach();
    await view.drawer.waitFor();
    assert.equal(await undo.count(), 0);

    release();
    assert.deepEqual(await lastSavedWeek(app), weekAfter(before, now));
    assert.equal(planRequests(), 1);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});
