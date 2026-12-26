import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import type { WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { eventually, openApp, type OpenApp } from "./helpers/browser-app.ts";

// These tests open the built app in Chromium as a browser with nothing
// saved, at a set date and in a set time zone, so run `pnpm build` first.

const STATE = "/api/planner-state?scope=weekly";
// Wednesday, December 23, 2026, 10:07 AM in Berlin.
const WEDNESDAY = { now: "2026-12-23T09:07:00Z", timeZone: "Europe/Berlin" };
const THIS_WEEK = "December 21–27 · Europe/Berlin";
const DEMO_WEEK = "September 14–20 · America/Chicago";

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const dialog = page.getByRole("dialog");
  return {
    dates: planner.locator(".eyebrow").first(),
    planner,
    dialog,
    columns: planner.locator(".day-track"),
    sampleBadge: page.getByText("Sample data", { exact: true }),
    loadDemo: page.getByRole("button", { name: "Load demo week" }),
    planWithAi: page.getByRole("button", { name: "Plan with AI", exact: true }),
    reset: page.getByRole("button", { name: "Reset weekly data" }),
    async formTimes() {
      const fields = dialog.locator('input[type="datetime-local"]');
      return [await fields.nth(0).inputValue(), await fields.nth(1).inputValue()];
    },
  };
}

/** The last week that the page saved, once a save holds what the test waits for. */
async function savedWeek(app: OpenApp, matches: (week: WeeklyPlannerSnapshot) => boolean) {
  const week = await eventually(() => {
    const save = app.requests.filter((request) => request.method === "PUT" && request.path === STATE).at(-1);
    const last = save && (JSON.parse(save.body) as { state: WeeklyPlannerSnapshot }).state;
    return last && matches(last) && last;
  }, "the planner never saved the week the test waits for");
  await app.idle();
  return week;
}

test("a new student starts on the rest of the current week, in the browser's time zone and empty", async () => {
  const app = await openApp({ start: "new", ...WEDNESDAY });
  try {
    const { page } = app;
    const view = screen(app);
    assert.equal(await view.dates.textContent(), THIS_WEEK);
    assert.deepEqual(await view.planner.locator(".day-heading strong").allTextContents(), ["21", "22", "23", "24", "25", "26", "27"]);
    assert.equal(await view.planner.locator(".corner-label").textContent(), "GMT+1");
    // Only the built-in meals: lunch on weekdays and dinner every day.
    assert.equal(await view.planner.locator(".calendar-block.fixed").count(), 12);
    assert.equal(await view.planner.locator(".calendar-block.task").count(), 0);
    assert.equal(await view.sampleBadge.count(), 0);
    assert.equal(await page.getByText("records are sample data").count(), 0);
    assert.ok(await view.planWithAi.isDisabled(), "there is nothing to plan with AI yet");

    // What is past cannot be planned: no slot before now, and the task form starts now.
    const slots = (day: number) => view.columns.nth(day).locator(".weekly-slot-button");
    assert.deepEqual([await slots(0).count(), await slots(1).count()], [0, 0]);
    assert.equal(await slots(2).first().getAttribute("aria-label"), "Add a flexible task on Wednesday at 10:30 AM");
    assert.equal(await slots(3).first().getAttribute("aria-label"), "Add a flexible task on Thursday at 6:00 AM");
    await view.planner.getByRole("button", { name: "+ Add task" }).click();
    assert.deepEqual(await view.formTimes(), ["2026-12-23T10:15", "2026-12-25T18:00"]);

    // A task that could have started on Monday is still planned from now on.
    await view.dialog.getByLabel("Task name").fill("Write lab report");
    await view.dialog.getByLabel("Earliest start").fill("2026-12-21T08:00");
    await view.dialog.getByLabel("Duration (minutes)").fill("480");
    await view.dialog.getByRole("button", { name: "Confirm task and replan" }).click();
    await view.planner.locator(".calendar-block.task").first().waitFor();
    const saved = await savedWeek(app, (week) => week.tasks.length === 1);
    assert.equal(saved.settings.timezone, "Europe/Berlin");
    assert.equal(saved.plan.metrics.scheduledMinutes, 480);
    const starts = saved.plan.blocks.map((block) => block.startAt).sort();
    assert.ok(starts[0] >= "2026-12-23T09:15", `the first block starts at ${starts[0]}`);

    // The week is no longer empty, and it comes back after a reload.
    assert.equal(await view.loadDemo.count(), 0);
    assert.equal(await view.planWithAi.isDisabled(), false);
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    assert.equal(await view.dates.textContent(), THIS_WEEK);
    assert.ok(await view.planner.locator(".calendar-block.task").count() > 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Load demo week shows the sample week, and Reset weekly data returns to the current one", async () => {
  const app = await openApp({ start: "new", ...WEDNESDAY });
  try {
    const { page } = app;
    const view = screen(app);
    const questions: string[] = [];
    let answer = false;
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      void (answer ? dialog.accept() : dialog.dismiss());
    });

    await view.loadDemo.click();
    assert.equal(await view.dates.textContent(), DEMO_WEEK);
    await view.sampleBadge.waitFor();
    assert.equal(await view.loadDemo.count(), 0);
    await savedWeek(app, (week) => week.settings.timezone === "America/Chicago");
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    assert.equal(await view.dates.textContent(), DEMO_WEEK);

    // The demo holds no work of the student's, so Reset does not ask.
    const reset = async () => {
      const reloaded = page.waitForEvent("load");
      await view.reset.click();
      await reloaded;
      await page.getByText("Changes saved").waitFor();
    };
    await savedWeek(app, () => true);
    await reset();
    assert.equal(await view.dates.textContent(), THIS_WEEK);
    await view.loadDemo.waitFor();
    assert.equal(await view.sampleBadge.count(), 0);
    assert.deepEqual(questions, []);

    // A week with the student's own task goes only after a yes.
    await view.planner.getByRole("button", { name: "+ Add task" }).click();
    await view.dialog.getByLabel("Task name").fill("Write lab report");
    await view.dialog.getByRole("button", { name: "Confirm task and replan" }).click();
    await savedWeek(app, (week) => week.tasks.length === 1);
    const deletes = () => app.requests.filter((request) => request.method === "DELETE").length;
    const before = deletes();
    await view.reset.click();
    await app.idle();
    assert.deepEqual(questions, ["Delete your saved week and start again? This cannot be undone."]);
    assert.equal(deletes(), before);
    assert.ok(await view.planner.locator(".calendar-block.task").count() > 0);
    answer = true;
    await reset();
    assert.equal(deletes(), before + 1);
    await view.loadDemo.waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("an empty week with a changed meal is the student's own, until the meal is back at its usual time", async () => {
  const app = await openApp({ start: "new", ...WEDNESDAY });
  try {
    const { page } = app;
    const view = screen(app);
    const questions: string[] = [];
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      void dialog.dismiss();
    });
    const setThursdayDinner = async (from: string, to: string) => {
      await view.columns.nth(3).getByRole("button", { name: /^Dinner, / }).click();
      await view.dialog.getByLabel("Starts").fill(`2026-12-24T${from}`);
      await view.dialog.getByLabel("Ends").fill(`2026-12-24T${to}`);
      await view.dialog.getByRole("button", { name: "Save event and replan" }).click();
      await view.dialog.waitFor({ state: "detached" });
    };
    const changes = (week: WeeklyPlannerSnapshot) => Object.keys(week.routineExceptions);

    // The demo week would replace the change, and a reset would delete it.
    await setThursdayDinner("20:00", "20:45");
    await savedWeek(app, (week) => changes(week).join() === "routine-dinner-2026-12-24");
    assert.equal(await view.loadDemo.count(), 0);
    await view.reset.click();
    await app.idle();
    assert.equal(questions.length, 1);
    assert.equal(app.requests.filter((request) => request.method === "DELETE").length, 0);

    await setThursdayDinner("18:30", "19:00");
    await savedWeek(app, (week) => changes(week).length === 0);
    await view.loadDemo.waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the demo week fills the whole planning workspace", async () => {
  const app = await openApp(WEDNESDAY);
  try {
    const view = screen(app);
    await view.sampleBadge.waitFor();
    const html = await app.page.content();
    const shown = [
      "Your capacity map", "Local scheduler · constraints validated", "Work rhythm", "Plan with AI",
      "Ask LoadLens", "+ Add task", "Workload heatmap", ">6 AM<", ">12 AM<", ">Lunch<", "Click to edit",
      "Click an open half-hour space to add a flexible task", "Add a flexible task on Monday at 8:00 AM",
      "Weekly breathing room", "Workload balance gap", "Review this schedule", "How does this plan fit your week?",
      "The local scheduler built this plan", "Choose this schedule", "does not register courses or update Canvas",
      "Estimate needed", "Estimated hours", "Course and Canvas records are sample data",
      'data-testid="weekly-contextual-coach-card"',
    ];
    assert.deepEqual(shown.filter((text) => !html.includes(text)), []);
    assert.match(html, /(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day is carrying the week\./);
    // Controls of earlier versions stay gone.
    assert.doesNotMatch(html, /Planning method|AI plan is on its way|Try another (AI )?plan|Accept proposed plan/i);
    assert.doesNotMatch(html, /weekly-sleep-target|Rhythm target|surprise.meeting|Explain with Claude/i);
    assert.doesNotMatch(html, /Interface preview: example responses only|<option value="180">3 hours<\/option>/i);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("no week shows until the saved one has loaded", async () => {
  const app = await openApp(WEDNESDAY);
  try {
    const { page } = app;
    const view = screen(app);
    await savedWeek(app, (week) => week.tasks.length > 0);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/planner-state?scope=weekly", async (route) => {
      await held;
      await route.fallback();
    });
    await page.reload();
    await page.getByText("Opening your week…").waitFor();
    await page.getByText("Loading saved data…").waitFor();
    assert.equal(await view.planner.count(), 0);
    assert.equal(await page.locator(".day-track, .eyebrow, .calendar-block").count(), 0);
    release();
    await page.getByText("Changes saved").waitFor();
    assert.equal(await view.dates.textContent(), DEMO_WEEK);
    assert.equal(await page.getByText("Opening your week…").count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a saved week that stops arriving halfway counts as not loaded after ten seconds", async () => {
  const stalled = createServer((_message, out) => {
    out.writeHead(200, { "content-type": "application/json" });
    out.write('{"schemaVersion":1,"state":');
  });
  await new Promise<void>((resolve) => stalled.listen(0, "127.0.0.1", resolve));
  const app = await openApp(WEDNESDAY);
  try {
    const { page } = app;
    const view = screen(app);
    await savedWeek(app, (week) => week.tasks.length > 0);
    // The page's timeouts pass fifty times faster, and it notes what it asked for.
    await page.addInitScript(() => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const asked: number[] = [];
      Reflect.set(globalThis, "askedTimeouts", asked);
      AbortSignal.timeout = (ms) => {
        asked.push(ms);
        return timeout(ms / 50);
      };
    });
    const url = `http://127.0.0.1:${(stalled.address() as AddressInfo).port}/`;
    await page.route(`**${STATE}`, (route) => route.continue({ url }));
    await page.reload();
    await page.getByText("Saved week did not load. Changes are not saved; reload to try again.").waitFor();
    assert.deepEqual(await page.evaluate(() => Reflect.get(globalThis, "askedTimeouts")), [10_000]);
    assert.equal(await view.dates.textContent(), THIS_WEEK);
    await view.loadDemo.waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    stalled.closeAllConnections();
    stalled.close();
    await app.close();
  }
});

test("late on Sunday the planner opens on the week ahead, and on a Friday tasks are due by Sunday", async () => {
  const sunday = await openApp({ start: "new", now: "2026-12-28T03:30:00Z", timeZone: "America/New_York" });
  try {
    const view = screen(sunday);
    assert.equal(await view.dates.textContent(), "December 28 – January 3 · America/New York");
    await view.planner.getByRole("button", { name: "+ Add task" }).click();
    assert.deepEqual(await view.formTimes(), ["2026-12-28T08:00", "2027-01-01T18:00"]);
  } finally {
    await sunday.close();
  }
  const friday = await openApp({ start: "new", now: "2026-12-25T15:00:00Z", timeZone: "America/New_York" });
  try {
    const view = screen(friday);
    await view.planner.getByRole("button", { name: "+ Add task" }).click();
    assert.deepEqual(await view.formTimes(), ["2026-12-25T10:00", "2026-12-27T21:00"]);
    assert.deepEqual([...sunday.errors, ...friday.errors], []);
  } finally {
    await friday.close();
  }
});
