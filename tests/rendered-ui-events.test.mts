import assert from "node:assert/strict";
import test from "node:test";
import { toLocalInput } from "../lib/loadlens/date-inputs.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, FlexibleTask } from "../lib/loadlens/types.ts";
import { openApp, type OpenApp } from "./helpers/browser-app.ts";
import { at, DECEMBER_WEEK, event, THURSDAY, TUESDAY, task, week } from "./helpers/december-week.ts";
import { lastSavedWeek, openSavedWeek } from "./helpers/saved-week.ts";

// These tests add, cancel and delete fixed events in the Weekly Planner of the
// built app in Chromium, so run `pnpm build` first. No AI is involved.

// Monday, December 21, 2026, 7 AM in Chicago, before the week's plan begins.
const MONDAY_MORNING = { now: "2026-12-21T13:00:00Z", timeZone: "America/Chicago" };

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const form = page.getByRole("dialog", { name: "Add events and replan" });
  const editor = page.getByRole("dialog", { name: "Edit calendar event" });
  const block = (title: string) => planner.locator(".calendar-block", { hasText: title });
  const canceled = planner.getByRole("region", { name: /^Canceled / });
  return {
    planner,
    form,
    editor,
    block,
    /** The list of what does not take place in the week on screen, and its rows. */
    canceled,
    canceledRows: () => canceled.getByRole("listitem").locator("span").allTextContents(),
    notice: planner.locator(".bottom-notice"),
    /** Opens a class or shift and says that it does not take place this time. */
    async cancel(title: string, explained: string) {
      await block(title).click();
      await editor.getByText(explained, { exact: true }).waitFor();
      await editor.getByRole("button", { name: "Canceled this week" }).click();
      await editor.waitFor({ state: "detached" });
    },
    async openForm() {
      await planner.getByRole("button", { name: "+ Add event" }).click();
      await form.waitFor();
    },
    async refusal() {
      await form.getByRole("button", { name: "Add and replan" }).click();
      return form.getByRole("alert").textContent();
    },
  };
}

/** The December week with only these events and tasks. */
function weekWith(tasks: FlexibleTask[], coreFixedEvents: FixedEvent[] = []) {
  const { settings } = week([]);
  return startingWeek(
    { coreFixedEvents, drafts: [], routineExceptions: {}, settings, tasks },
    Date.parse(MONDAY_MORNING.now),
  );
}

test("a class added by hand stands on each of its days, with its commutes, and is still there after a reload", async () => {
  const app = await openApp({ start: "new", ...MONDAY_MORNING });
  try {
    const { page } = app;
    const view = screen(app);
    await view.openForm();

    // What the form still needs, it asks for, and nothing is added.
    assert.equal(await view.refusal(), "Give the event a title.");
    await view.form.getByLabel("Title").fill("Chemistry 101");
    assert.equal(await view.refusal(), "Choose at least one day.");
    for (const day of ["Mon 21", "Tue 22", "Wed 23", "Fri 25"]) await view.form.getByLabel(day).check();
    await view.form.getByLabel("Tue 22").uncheck();
    assert.equal(await view.refusal(), "Enter when the event starts and ends.");
    await view.form.getByLabel("Starts").fill("10:00");
    await view.form.getByLabel("Ends").fill("10:00");
    assert.equal(await view.refusal(), "The event must end after it starts.");
    assert.equal(await view.block("Chemistry 101").count(), 0);

    await view.form.getByLabel("Ends").fill("10:50");
    await view.form.getByText("Lasts 50m", { exact: true }).waitFor();
    assert.equal(await view.form.getByLabel("Location").inputValue(), "campus");
    await view.form.getByRole("button", { name: "Add and replan" }).click();
    await view.form.waitFor({ state: "detached" });

    const columns = view.planner.locator(".day-track");
    for (const [day, blocks] of [1, 0, 1, 0, 1, 0, 0].entries()) {
      const column = columns.nth(day);
      assert.equal(await column.locator(".calendar-block", { hasText: "Chemistry 101" }).count(), blocks, `day ${day}`);
      assert.equal(await column.locator(".calendar-block", { hasText: "Commute" }).count(), 2 * blocks, `day ${day}`);
    }
    const saved = await lastSavedWeek(app);
    assert.deepEqual(saved.coreFixedEvents.map(({ title, category, location }) => ({ title, category, location })), [
      ...Array(3).fill({ title: "Chemistry 101", category: "class", location: "campus" }),
    ]);

    await page.reload();
    await view.block("Chemistry 101").first().waitFor();
    assert.equal(await view.block("Chemistry 101").count(), 3);
    assert.equal(app.requests.filter(({ path }) => path.startsWith("/api/claude")).length, 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("planned work makes room for an added event, and one that ends before it starts runs into the next day", async () => {
  const app = await openApp({ start: "new", ...MONDAY_MORNING });
  try {
    const view = screen(app);
    await openSavedWeek(app, weekWith([
      task("Essay", 120, {
        earliestStartAt: at(THURSDAY, "09:00"),
        deadlineAt: at(THURSDAY, "18:00"),
        splitting: { allowed: false },
      }),
    ]));
    const [before] = (await lastSavedWeek(app)).plan.blocks;
    const [startsAt, endsAt] = [before.startAt, before.endAt]
      .map((instant) => toLocalInput(instant, DECEMBER_WEEK.timeZone).slice(11));

    // A meeting over the very time that the essay has.
    await view.openForm();
    await view.form.getByLabel("Title").fill("Advising");
    await view.form.getByLabel("Thu 24").check();
    await view.form.getByLabel("Event type").selectOption("meeting");
    await view.form.getByLabel("Location").selectOption("online");
    await view.form.getByLabel("Starts").fill(startsAt);
    await view.form.getByLabel("Ends").fill(endsAt);
    await view.form.getByRole("button", { name: "Add and replan" }).click();
    await view.block("Advising").waitFor();

    await view.openForm();
    await view.form.getByLabel("Title").fill("Inventory night");
    await view.form.getByLabel("Thu 24").check();
    await view.form.getByLabel("Event type").selectOption("work");
    assert.equal(await view.form.getByLabel("Location").inputValue(), "off-campus");
    await view.form.getByLabel("Starts").fill("19:30");
    await view.form.getByLabel("Ends").fill("01:00");
    await view.form.getByText("Lasts 5h 30m, until the next day").waitFor();
    await view.form.getByRole("button", { name: "Add and replan" }).click();
    await view.block("Inventory night").waitFor();

    const saved = await lastSavedWeek(app);
    const [advising, night] = saved.coreFixedEvents;
    assert.deepEqual([night.startAt, night.endAt], ["2026-12-24T19:30:00-06:00", "2026-12-25T01:00:00-06:00"]);
    assert.equal(Date.parse(advising.startAt), Date.parse(before.startAt));
    assert.equal(saved.plan.blocks.length, 1);
    const [essay] = saved.plan.blocks;
    assert.ok(
      Date.parse(essay.startAt) >= Date.parse(advising.endAt) || Date.parse(essay.endAt) <= Date.parse(advising.startAt),
      `the essay still starts at ${essay.startAt}`,
    );
    assert.equal(saved.plan.feasibility, "feasible");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a student's own event can be deleted, and only that one goes", async () => {
  const app = await openApp({ start: "new", ...MONDAY_MORNING });
  try {
    const { page } = app;
    const view = screen(app);
    const lab = { ...event("lab", at(TUESDAY, "10:00"), at(TUESDAY, "12:00")), title: "Biology lab", location: "campus" as const };
    const shift = { ...event("shift", at(THURSDAY, "09:00"), at(THURSDAY, "12:00")), title: "Library shift" };
    await openSavedWeek(app, weekWith([], [lab, shift]));
    assert.equal(await view.block("Commute").count(), 2);

    // A meal that LoadLens adds by itself has no delete button.
    await view.block("Dinner").first().click();
    await view.editor.waitFor();
    assert.equal(await view.editor.getByRole("button", { name: /^Delete / }).count(), 0);
    await view.editor.getByRole("button", { name: "Cancel" }).click();

    // The Coach forgets a deleted event it was asked about.
    await view.block("Biology lab").click();
    await view.editor.getByRole("button", { name: "Ask LoadLens about this" }).click();
    const coach = page.getByRole("dialog", { name: "LoadLens Coach" });
    const discussing = coach.getByText("Discussing: Biology lab");
    await discussing.waitFor();
    await coach.getByRole("button", { name: "Close LoadLens Coach" }).click();

    await view.block("Biology lab").click();
    await view.editor.getByRole("button", { name: "Delete Biology lab" }).click();
    await view.editor.waitFor({ state: "detached" });
    await view.block("Biology lab").waitFor({ state: "detached" });
    assert.equal(await view.block("Commute").count(), 0);
    assert.equal(await view.block("Library shift").count(), 1);
    assert.deepEqual((await lastSavedWeek(app)).coreFixedEvents.map(({ id }) => id), ["shift"]);

    await view.planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
    await coach.waitFor();
    assert.equal(await discussing.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a class or shift that is canceled leaves the week until one press puts it back, and the week after has it", async () => {
  const app = await openApp({ start: "new", ...MONDAY_MORNING });
  try {
    const { page } = app;
    const view = screen(app);
    const lab: FixedEvent = {
      ...event("lab", at(TUESDAY, "10:00"), at(TUESDAY, "12:00")), title: "Biology lab", category: "class", location: "campus",
    };
    const shift: FixedEvent = { ...event("shift", at(THURSDAY, "09:00"), at(THURSDAY, "12:00")), title: "Library shift", category: "work" };
    const dentist = { ...event("dentist", at(THURSDAY, "14:00"), at(THURSDAY, "15:00")), title: "Dentist" };
    const before = weekWith([task("Essay", 120, { deadlineAt: at(TUESDAY, "18:00") })], [lab, shift, dentist]);
    await openSavedWeek(app, before);

    // What happens once has no week after it, so it can only be deleted.
    await view.block("Dentist").click();
    await view.editor.getByRole("button", { name: "Delete Dentist" }).waitFor();
    assert.equal(await view.editor.getByRole("button", { name: /^Canceled/ }).count(), 0);
    await view.editor.getByRole("button", { name: "Cancel" }).click();

    await view.cancel("Biology lab", "LoadLens plans this class every week, until you delete it.");
    await view.notice.getByText("Biology lab on Tuesday is canceled this week and comes back the week after.", { exact: true }).waitFor();
    assert.equal(await view.block("Biology lab").count(), 0);
    assert.equal(await view.block("Commute").count(), 0);
    await view.notice.getByRole("button", { name: "Undo" }).click();
    await view.canceled.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), before);

    await view.cancel("Library shift", "LoadLens plans this shift every week, until you delete it.");
    await view.cancel("Biology lab", "LoadLens plans this class every week, until you delete it.");
    await app.idle();
    await page.reload();
    await view.canceled.waitFor();
    assert.deepEqual(await view.canceledRows(), [
      "Biology lab, Tuesday, 10:00 AM to 12:00 PM",
      "Library shift, Thursday, 9:00 AM to 12:00 PM",
    ]);

    // They are back in the week after, where the student can cancel them again.
    await view.planner.getByRole("button", { name: "Next week" }).click();
    assert.equal(await view.canceled.count(), 0);
    await view.block("Library shift").waitFor();
    await view.block("Biology lab").click();
    await view.editor.getByRole("button", { name: "Canceled next week" }).click();
    await view.notice.getByText("Biology lab on Tuesday is canceled next week and comes back the week after.", { exact: true }).waitFor();
    await view.planner.getByRole("region", { name: "Canceled next week" }).waitFor();
    assert.deepEqual(await view.canceledRows(), ["Biology lab, Tuesday, 10:00 AM to 12:00 PM"]);
    await view.planner.getByRole("button", { name: "This week" }).click();

    // The keyboard focus stays with the list, and then with the calendar.
    const focused = () => page.evaluate(() => {
      const labelledBy = document.activeElement?.getAttribute("aria-labelledby");
      return labelledBy && document.getElementById(labelledBy)?.textContent;
    });
    await view.canceled.getByRole("button", { name: "Put it back: Library shift, Thursday, 9:00 AM to 12:00 PM" }).press("Enter");
    await view.block("Library shift").waitFor();
    assert.equal(await focused(), "Canceled this week");
    await view.canceled.getByRole("button", { name: /^Put it back: Biology lab/ }).press("Enter");
    await view.canceled.waitFor({ state: "detached" });
    assert.equal(await focused(), "Your capacity map");
    assert.equal(await view.block("Biology lab").count(), 1);
    assert.equal(await view.block("Commute").count(), 2);
    const { cancelled, coreFixedEvents, nextWeek } = await lastSavedWeek(app);
    assert.equal(cancelled, undefined);
    assert.deepEqual(coreFixedEvents, [dentist, shift, lab]);
    assert.deepEqual([nextWeek?.cancelled, nextWeek?.coreFixedEvents].map((events) => events?.map(({ id }) => id)), [["lab"], ["shift"]]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("events that overlap are named where the week needs attention, and each can be opened there", async () => {
  const app = await openApp({ start: "new", ...MONDAY_MORNING });
  try {
    const { page } = app;
    const view = screen(app);
    const advising = { ...event("advising", at(TUESDAY, "10:00"), at(TUESDAY, "11:00")), title: "Advising" };
    const dentist = { ...event("dentist", at(TUESDAY, "10:30"), at(TUESDAY, "12:00")), title: "Dentist" };
    const shift = { ...event("shift", at(THURSDAY, "16:00"), at(THURSDAY, "22:00")), title: "Evening shift" };
    await openSavedWeek(app, weekWith([], [advising, dentist, shift]));
    const status = page.locator(".status-panel");
    const attention = page.locator(".tradeoffs-review-card");

    assert.equal(await status.locator("strong").textContent(), "Needs a change");
    assert.equal(await status.locator("p").textContent(), "Some of your events overlap, so you cannot make them all.");
    await attention.getByText("Advising and Dentist overlap").waitFor();
    await attention.getByText("Tuesday, 10:30 AM to 11:00 AM").waitFor();
    await attention.getByText("Thursday leaves no half hour for dinner.").waitFor();
    assert.equal(await page.getByText("of must-do work cannot fit").count(), 0);
    await page.getByText("Change or delete one of the events that overlap, and LoadLens plans the week again.").waitFor();

    await attention.getByRole("button", { name: "Edit Dentist" }).click();
    const save = view.editor.getByRole("button", { name: "Save event and replan" });
    await view.editor.getByLabel("Starts").fill("2026-12-23T11:00");
    await save.click();
    assert.equal(await view.editor.getByRole("alert").textContent(), "The event must end after it starts.");
    await view.editor.getByLabel("Starts").fill("2026-12-22T11:00");
    await save.click();
    await attention.getByText("Advising and Dentist overlap").waitFor({ state: "detached" });
    assert.equal(await status.locator("strong").textContent(), "Feasible");
    // The missing dinner is no reason to change the week, but stays in view.
    assert.equal(await attention.getByText("Thursday leaves no half hour for dinner.").count(), 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a sample event of the demo week can be changed but not deleted", async () => {
  const app = await openApp();
  try {
    const view = screen(app);
    const imported = view.planner.locator(".calendar-block.fixed.class").first();
    await imported.click();
    await view.editor.getByRole("button", { name: "Save event and replan" }).waitFor();
    assert.equal(await view.editor.getByRole("button", { name: /^(Canceled|Delete) / }).count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
