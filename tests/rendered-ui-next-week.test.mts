import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { newWeekAfter, weekAhead } from "../lib/loadlens/new-week.ts";
import type { WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { type OpenApp, openApp, speedUpIntervals, waitUntilLoaded } from "./helpers/browser-app.ts";
import { chemistry, icsFile, importScreen, LAB, ORIENTATION, problemSet, SPRING } from "./helpers/calendar-import.ts";
import { at, event, MONDAY, SUNDAY, task, TUESDAY, WEDNESDAY, week } from "./helpers/december-week.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek } from "./helpers/saved-week.ts";

// These tests plan the next week in the built app while the current one,
// December 21 to 27, 2026, in Chicago, is still under way. Run `pnpm build`
// first. The AI model is a stub.

const NOW = at(WEDNESDAY, "10:07");
const NEXT_MONDAY = "2026-12-28";
const NEXT_WEDNESDAY = at("2026-12-30", "10:07");
const THIS_DATES = "December 21–27 · America/Chicago";
const NEXT_DATES = "December 28 – January 3 · America/Chicago";
const DUE_LATER = at("2027-01-08", "17:00");

const statistics: FixedEvent = {
  ...event("statistics", at(TUESDAY, "13:00"), at(TUESDAY, "14:15")), title: "Statistics", category: "class",
};
const dentist = { ...event("dentist", at(MONDAY, "10:00"), at(MONDAY, "11:00")), title: "Dentist" };

function draft(id: string, title: string, deadlineAt: string): ImportedTaskDraft {
  return { id, title, deadlineAt, source: { kind: "calendar", label: "Calendar" }, confirmationState: "estimate-needed" };
}

/** A saved week with work for this week, and a paper that can start only in the next. */
function savedAt(now: string, changes: Partial<Parameters<typeof startingWeek>[0]> = {}) {
  return startingWeek({
    settings: week([]).settings,
    coreFixedEvents: [statistics, dentist],
    routineExceptions: {},
    tasks: [
      task("essay", 300, { title: "Essay", deadlineAt: at(SUNDAY, "17:00") }),
      task("paper", 240, { title: "Term paper", earliestStartAt: at(NEXT_MONDAY, "08:00"), deadlineAt: DUE_LATER }),
    ],
    drafts: [],
    ...changes,
  }, Date.parse(now));
}

const CURRENT = savedAt(at(MONDAY, "08:00"));

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const choice = planner.getByRole("group", { name: "Week to plan" });
  return {
    planner,
    choice,
    thisWeek: choice.getByRole("button", { name: "This week" }),
    nextWeek: choice.getByRole("button", { name: "Next week" }),
    dates: planner.locator(".intro-row .eyebrow"),
    verdict: () => planner.locator(".status-panel").locator("strong, p").allTextContents(),
    heading: planner.getByRole("heading", { level: 1 }),
    ended: planner.getByRole("region", { name: "Go on to the new week when you are ready" }),
    /** The rows of the Tradeoffs card. */
    attention: planner.locator(".attention-list article"),
    /** What each day of the grid holds, with its times. */
    grid: () => planner.locator(".day-track").evaluateAll((tracks) => tracks.map((track) =>
      [...track.querySelectorAll(".calendar-block")].map((block) => block.getAttribute("aria-label") ?? ""))),
    /** What the planner says of the last change, and the button that takes it back. */
    notice: planner.locator(".bottom-notice"),
    undo: planner.getByRole("button", { name: "Undo", exact: true }),
    /** Adds a class, or an event of another kind, on one day of the week on screen. */
    async addEvent(title: string, day: string, kind = "class") {
      await planner.getByRole("button", { name: "+ Add event" }).click();
      const form = page.getByRole("dialog", { name: "Add events and replan" });
      await form.getByLabel("Title").fill(title);
      await form.getByLabel(day).check();
      await form.getByLabel("Event type").selectOption(kind);
      await form.getByLabel("Starts").fill("09:00");
      await form.getByLabel("Ends").fill("10:15");
      await form.getByRole("button", { name: "Add and replan" }).click();
      await form.waitFor({ state: "detached" });
    },
    async addTask(title: string, minutes: string, deadline: string) {
      await planner.getByRole("button", { name: "+ Add task" }).click();
      const form = page.getByRole("dialog", { name: "Add task and replan" });
      await form.getByLabel("Task name").fill(title);
      await form.getByLabel("Duration (minutes)").fill(minutes);
      await form.getByLabel("Deadline").fill(deadline);
      await form.getByRole("button", { name: "Confirm task and replan" }).click();
      await form.waitFor({ state: "detached" });
    },
  };
}

const holds = (grid: string[][], title: string) => grid.flat().some((label) => label.startsWith(`${title},`));

function saves(app: OpenApp) {
  return app.requests.filter(({ method }) => method === "PUT").length;
}

/** Waits for a save that the page would make on its own, and returns how many it has made. */
async function savesAfterAWhile(app: OpenApp) {
  await app.idle();
  return saves(app);
}

test("a student plans next week, and finds this week as it was", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const view = screen(app);
    await openSavedWeek(app, CURRENT);
    const thisGrid = await view.grid();
    assert.ok(holds(thisGrid, "Essay") && holds(thisGrid, "Dentist") && !holds(thisGrid, "Term paper"));
    // The term paper is not missing here, so the AI can plan the rest.
    await view.planner.locator(".status-panel").getByText("4h can wait until the week after.").waitFor();
    await view.planner.getByLabel("Planning metrics").getByText("4h can wait until the week after").waitFor();
    assert.deepEqual(await view.attention.allTextContents(), ["Term paper4h can wait until the week after.Edit"]);
    assert.ok(await view.planner.getByRole("button", { name: "Plan with AI", exact: true }).isEnabled());
    const savesBefore = saves(app);

    await view.nextWeek.click();
    assert.equal(await view.dates.textContent(), NEXT_DATES);
    assert.equal(await view.heading.textContent(), "Is next week actually doable?");
    assert.equal(await view.nextWeek.getAttribute("aria-pressed"), "true");
    // It has the classes of this week and the work that waits for it, but no one-off event.
    const nextGrid = await view.grid();
    assert.ok(nextGrid[1].some((label) => /^Statistics, .*1:00 PM.*2:15 PM/.test(label)), nextGrid[1].join("; "));
    assert.ok(holds(nextGrid, "Term paper") && !holds(nextGrid, "Dentist") && !holds(nextGrid, "Essay"));

    await view.thisWeek.click();
    assert.equal(await view.dates.textContent(), THIS_DATES);
    assert.equal(await view.heading.textContent(), "Is this week actually doable?");
    assert.deepEqual(await view.grid(), thisGrid);
    assert.equal(await savesAfterAWhile(app), savesBefore, "looking at next week saved something");

    await view.nextWeek.click();
    await view.addTask("Club budget", "120", "2026-12-30T17:00");
    const plannedGrid = await view.grid();
    assert.ok(holds(plannedGrid, "Club budget") && holds(plannedGrid, "Term paper"));
    const stored = await lastSavedWeek(app);
    assert.equal(saves(app), savesBefore + 1);
    assert.deepEqual(stored.tasks.map(({ id }) => id), ["essay"]);
    assert.deepEqual(stored.plan.blocks, CURRENT.plan.blocks);
    assert.deepEqual(stored.coreFixedEvents, CURRENT.coreFixedEvents);
    assert.deepEqual(stored.nextWeek?.tasks.map(({ title }) => title), ["Term paper", "Club budget"]);

    await view.thisWeek.click();
    assert.deepEqual(await view.grid(), thisGrid);
    // A change in this week leaves the next one alone.
    await view.addTask("Laundry", "60", "2026-12-26T17:00");
    assert.ok(holds(await view.grid(), "Laundry"));
    const both = await lastSavedWeek(app);
    assert.deepEqual(both.nextWeek, stored.nextWeek);
    assert.deepEqual(both.tasks.map(({ title }) => title), ["Essay", "Laundry"]);
    // Work with one id in both weeks would be one task that goes on.
    const ids = [...both.tasks, ...both.nextWeek?.tasks ?? []].map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length, ids.join());

    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await view.dates.textContent(), THIS_DATES);
    assert.ok(holds(await view.grid(), "Laundry"));
    await view.nextWeek.click();
    assert.deepEqual(await view.grid(), plannedGrid);
    assert.equal(await savesAfterAWhile(app), savesBefore + 2);

    // A copy holds both weeks, whichever is on screen.
    const download = page.waitForEvent("download");
    await view.planner.getByRole("button", { name: "Save a copy" }).click();
    const copy = JSON.parse(await readFile(await (await download).path(), "utf8")) as { state: WeeklyPlannerSnapshot };
    assert.deepEqual(copy.state, both);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

/** The same student once they have planned next week too, with an AI plan. */
function withNextWeek(): WeeklyPlannerSnapshot {
  const { current, next } = weekAhead(CURRENT);
  const { drafts, ...nextWeek } = next;
  return asJson({ ...current, drafts, nextWeek: { ...nextWeek, planSource: "claude", localPlan: nextWeek.plan } });
}

function asJson<T>(value: T) {
  return JSON.parse(JSON.stringify(value)) as T;
}

/** The title, id and start of each event, for a look at which week holds what. */
function eventsOf({ coreFixedEvents }: Pick<WeeklyPlannerSnapshot, "coreFixedEvents">) {
  return coreFixedEvents.map(({ id, startAt, title }) => [title, id, startAt]);
}

const CHEMISTRY_NEXT_WEEK =
  "LoadLens added Chemistry 101 to next week too and planned that week again, because classes and work shifts repeat.";

test("a class added this week goes into the next one that is planned already, and one press takes it out there", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    const before = withNextWeek();
    await openSavedWeek(app, before);
    await view.addEvent("Birthday", "Sat 26", "personal");
    const oneOff = await lastSavedWeek(app);
    assert.deepEqual(oneOff.nextWeek, before.nextWeek);
    assert.equal(await view.notice.count(), 0, "an event that happens once has nothing to say");

    await app.setTime(at(WEDNESDAY, "10:08"));
    await view.addEvent("Chemistry 101", "Thu 24");
    await view.notice.getByText(CHEMISTRY_NEXT_WEEK, { exact: true }).waitFor();
    const both = await lastSavedWeek(app);
    assert.ok(both.nextWeek);
    const [chemistry] = both.coreFixedEvents.slice(-1);
    assert.deepEqual([chemistry.title, chemistry.startAt], ["Chemistry 101", at("2026-12-24", "09:00")]);
    assert.deepEqual(eventsOf(both.nextWeek), [
      ["Statistics", statistics.id, at("2026-12-29", "13:00")],
      ["Chemistry 101", chemistry.id, at("2026-12-31", "09:00")],
    ]);
    assert.equal(both.nextWeek.planSource, "deterministic");

    // It is out of next week again, whose AI plan is back, and stays in this one.
    await view.undo.click();
    await view.notice.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), { ...both, nextWeek: before.nextWeek });
    assert.ok(holds(await view.grid(), "Chemistry 101"));

    // What was no class and becomes one follows the same way.
    await view.planner.getByRole("button", { name: /^Birthday, / }).click();
    const editor = app.page.getByRole("dialog", { name: "Edit calendar event" });
    await editor.getByLabel("Event type").selectOption("work");
    await editor.getByRole("button", { name: "Save event and replan" }).click();
    await view.notice.getByText("LoadLens added Birthday to next week too").waitFor();
    await view.nextWeek.click();
    const nextGrid = await view.grid();
    assert.ok(nextGrid[5].some((label) => label.startsWith("Birthday,")), nextGrid[5].join("; "));
    assert.ok(!holds(nextGrid, "Chemistry 101"));
    // A class that comes into next week is no class of this one.
    await view.addEvent("Chemistry lab", "Thu 31");
    assert.equal(await view.notice.count(), 0);
    assert.ok(!eventsOf(await lastSavedWeek(app)).flat().includes("Chemistry lab"));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a class deleted this week leaves the next one that is planned already, and one press brings it back there", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    const editor = app.page.getByRole("dialog", { name: "Edit calendar event" });
    const before = withNextWeek();
    await openSavedWeek(app, before);

    // One that is only canceled this week takes place next week as planned.
    await view.planner.getByRole("button", { name: /^Statistics, / }).click();
    await editor.getByRole("button", { name: "Canceled this week" }).click();
    await view.notice.getByText("Statistics on Tuesday is canceled this week").waitFor();
    assert.deepEqual((await lastSavedWeek(app)).nextWeek, before.nextWeek);
    await view.undo.click();
    await view.notice.waitFor({ state: "detached" });

    await view.planner.getByRole("button", { name: /^Dentist, / }).click();
    await editor.getByRole("button", { name: "Delete Dentist" }).click();
    await editor.waitFor({ state: "detached" });
    assert.equal(await view.notice.count(), 0, "an event that happens once has nothing to say");

    await view.planner.getByRole("button", { name: /^Statistics, / }).click();
    await editor.getByRole("button", { name: "Delete Statistics" }).click();
    await view.notice.getByText(
      "LoadLens took Statistics out of next week too and planned that week again, because classes and work shifts repeat.",
      { exact: true },
    ).waitFor();
    const gone = await lastSavedWeek(app);
    assert.deepEqual([gone.coreFixedEvents, gone.nextWeek?.coreFixedEvents], [[], []]);
    assert.equal(gone.nextWeek?.planSource, "deterministic");

    await view.undo.click();
    await view.notice.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), { ...gone, nextWeek: before.nextWeek });
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("an import brings its classes into both weeks, and one press takes them out of both", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const calendar = importScreen(app);
    const view = screen(app);
    const before = withNextWeek();
    await openSavedWeek(app, before);
    // Two events that stay show that it is the same calendar later, when the lab has gone.
    const evenings = [
      ["UID:recital@home", "DTSTART:20261227T000000Z", "DTEND:20261227T010000Z", "SUMMARY:Recital"],
      ["UID:concert@home", "DTSTART:20261226T000000Z", "DTEND:20261226T010000Z", "SUMMARY:Concert"],
    ];
    await calendar.bringIn(LAB, ...evenings);
    await calendar.told(
      "LoadLens added 3 events. It added the classes and work shifts to next week too and planned that week again.",
    ).waitFor();
    const both = await lastSavedWeek(app);
    assert.deepEqual(both.coreFixedEvents.slice(-3).map(({ title }) => title).sort(), ["Concert", "Organic Lab", "Recital"]);
    assert.deepEqual(both.nextWeek?.coreFixedEvents.map(({ title }) => title), ["Statistics", "Organic Lab"]);

    await calendar.undo.click();
    await view.notice.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), before);

    // Once the calendar has lectures in the place of the lab, both weeks have them there.
    await calendar.bringIn(LAB, ...evenings);
    const withLab = await lastSavedWeek(app);
    await calendar.bringIn(ORIENTATION, chemistry("09"), ...evenings, SPRING);
    await calendar.told(
      "LoadLens added 3 events, and removed 1 event. It changed the classes and work shifts of next week too and planned that week again.",
    ).waitFor();
    const changed = await lastSavedWeek(app);
    const lectures = Array(3).fill("CHEM 101");
    assert.deepEqual(changed.coreFixedEvents.slice(-5).map(({ title }) => title).sort(), [...lectures, "Concert", "Recital"]);
    assert.deepEqual(changed.nextWeek?.coreFixedEvents.map(({ title }) => title), ["Statistics", ...lectures]);
    await calendar.undo.click();
    await view.notice.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), withLab);
    await openSavedWeek(app, before);

    // Next week has the lectures from the calendar already, so this week's import adds none there.
    await view.nextWeek.click();
    await app.setTime(at(WEDNESDAY, "10:08"));
    await calendar.bringIn(chemistry("09"));
    const planned = await lastSavedWeek(app);
    assert.deepEqual(planned.nextWeek?.coreFixedEvents.map(({ title }) => title), ["Statistics", ...lectures]);
    await view.thisWeek.click();
    await app.setTime(at(WEDNESDAY, "10:09"));
    await calendar.bringIn(chemistry("09"));
    await calendar.told("LoadLens added 3 events.").waitFor();
    assert.deepEqual((await lastSavedWeek(app)).nextWeek, planned.nextWeek);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a class that the Coach adds goes into both weeks, and its Undo takes it out of both", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    type: "change_proposal",
    message: "Add the class.",
    citedFactIds: [],
    citedItemIds: [],
    operation: "create",
    itemKind: "fixed-event",
    targetId: "none",
    changes: [
      { field: "title", value: "Chemistry 101" },
      { field: "startAt", value: at("2026-12-24", "09:00") },
      { field: "endAt", value: at("2026-12-24", "10:15") },
      { field: "category", value: "class" },
      { field: "location", value: "online" },
    ],
  }));
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const view = screen(app);
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    const before = withNextWeek();
    await openSavedWeek(app, before);
    await view.planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
    await drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill("Add Chemistry 101 on Thursday, 9 to 10:15.");
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    await page.getByRole("group", { name: "Proposal actions" }).getByRole("button", { name: "Apply", exact: true }).click();
    await view.notice.getByText(CHEMISTRY_NEXT_WEEK, { exact: true }).waitFor();
    await drawer.getByText("Chemistry 101 was added. LoadLens recalculated the week").waitFor();
    const both = await lastSavedWeek(app);
    assert.deepEqual([both, both.nextWeek].map((week) => week?.coreFixedEvents.at(-1)?.title), ["Chemistry 101", "Chemistry 101"]);

    await drawer.getByRole("button", { name: "↶ Undo last change" }).click();
    await view.notice.waitFor({ state: "detached" });
    const undone = await lastSavedWeek(app);
    assert.deepEqual(undone.nextWeek, before.nextWeek);
    assert.deepEqual(undone.coreFixedEvents, before.coreFixedEvents);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a class that is canceled in the chat is back in the week after, one that is given up leaves both, and Undo brings each back", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const proposal = (operation: string) => ({
    type: "change_proposal",
    message: "I can take the class out.",
    citedFactIds: [],
    citedItemIds: [],
    operation,
    itemKind: "fixed-event",
    targetId: "statistics",
    changes: [],
  });
  const answer = {
    ...proposal("none"),
    type: "answer",
    message: "No, it is canceled.",
    citedItemIds: ["statistics"],
    itemKind: "none",
    targetId: "none",
  };
  const replies = [proposal("cancel"), answer, proposal("delete")];
  const fetchStub = stubFetch(() => claudeReply(replies.shift()));
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const view = screen(app);
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    const canceled = page.getByRole("region", { name: "Canceled this week" });
    const before = withNextWeek();
    await openSavedWeek(app, before);
    const say = async (message: string) => {
      await drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill(message);
      await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    };
    /** Applies what the Coach proposes, once its card says what will become of the class. */
    const change = async (message: string, proposed: string) => {
      await say(message);
      await drawer.getByRole("article", { name: "Proposed change for Statistics" }).getByText(proposed).waitFor();
      await page.getByRole("group", { name: "Proposal actions" }).getByRole("button", { name: "Apply", exact: true }).click();
    };
    const undo = async () => {
      await drawer.getByRole("button", { name: "↶ Undo last change" }).click();
      await canceled.waitFor({ state: "detached" });
      const undone = await lastSavedWeek(app);
      assert.deepEqual([undone.coreFixedEvents.map(({ id }) => id).sort(), undone.cancelled], [["dentist", "statistics"], undefined]);
      assert.deepEqual(undone.nextWeek, before.nextWeek);
    };
    await view.planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();

    await change("My statistics class on Tuesday was canceled.", "Canceled this time, back the week after");
    await drawer.getByText("Statistics is canceled this time and comes back the week after. LoadLens recalculated the week").waitFor();
    await canceled.getByText("Statistics, Tuesday, 1:00 PM to 2:15 PM", { exact: true }).waitFor();
    const once = await lastSavedWeek(app);
    assert.deepEqual([once.coreFixedEvents, once.cancelled], [[dentist], [statistics]]);
    assert.deepEqual(once.nextWeek, before.nextWeek);
    assert.equal(await view.notice.count(), 0);
    // The Coach learns of it with the next question.
    await say("Do I have statistics this week?");
    await drawer.getByText("Canceled: Tue, Dec 22, 1:00 PM to 2:15 PM").waitFor();
    await undo();

    await change("I dropped statistics.", "Deleted for good");
    await drawer.getByText("Statistics was deleted. LoadLens recalculated the week").waitFor();
    await view.notice.getByText("LoadLens took Statistics out of next week too").waitFor();
    const given = await lastSavedWeek(app);
    assert.deepEqual([given.coreFixedEvents, given.cancelled, given.nextWeek?.coreFixedEvents], [[dentist], undefined, []]);
    await undo();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the week that the student planned opens once this week is over", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    const { current, next } = weekAhead(CURRENT);
    const { drafts, ...nextWeek } = next;
    const saved = { ...current, drafts, nextWeek };
    await speedUpIntervals(app);
    await openSavedWeek(app, saved, at(SUNDAY, "20:40"));
    const savesBefore = saves(app);
    await view.nextWeek.click();
    const plannedGrid = await view.grid();

    // The student still has next week on screen when this one ends.
    await app.setTime(at(SUNDAY, "21:05"));
    await view.ended.getByText("It opens as you planned it").waitFor();
    assert.equal(await view.choice.count(), 0);
    assert.equal(await savesAfterAWhile(app), savesBefore);
    await view.ended.getByRole("button", { name: "Start the new week" }).click();
    await view.planner.getByRole("heading", { name: "Is this week actually doable?" }).waitFor();
    assert.equal(await view.dates.textContent(), NEXT_DATES);
    assert.equal(await view.ended.count(), 0);
    assert.deepEqual(await view.grid(), plannedGrid);
    const opened = await lastSavedWeek(app);
    assert.equal("nextWeek" in opened, false);
    assert.equal(opened.handover?.isPlanned, true);
    assert.deepEqual(opened.plan, nextWeek.plan);

    // Another student comes back later, and has left work over in the meantime.
    const late = task("reading", 60, { title: "Reading", earliestStartAt: at(NEXT_MONDAY, "08:00"), deadlineAt: DUE_LATER });
    const withMore: WeeklyPlannerSnapshot = { ...saved, tasks: [...saved.tasks, late] };
    await openSavedWeek(app, withMore, NEXT_WEDNESDAY);
    const notice = view.planner.getByRole("region", { name: "Your week of December 21–27 is over, so here is the one you planned" });
    assert.deepEqual(await notice.getByRole("listitem").allTextContents(), [
      "Still to do: Reading",
      "Left behind, as events that happen once: Dentist",
    ]);
    const { handover, week: begun } = newWeekAfter(withMore, Date.parse(NEXT_WEDNESDAY));
    assert.deepEqual(await lastSavedWeek(app), asJson({ ...begun, handover }));
    assert.ok(holds(await view.grid(), "Term paper") && holds(await view.grid(), "Reading"));
    // That is about the week that began, not about the one after it.
    await view.nextWeek.click();
    assert.equal(await notice.count(), 0);
    await view.thisWeek.click();
    assert.equal(await notice.count(), 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("switching weeks drops the AI plan request and the Coach's Undo of the week before", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // First the Coach's answer, and then an AI plan that comes too late.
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
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const view = screen(app);
    const undo = page.getByRole("button", { name: "↶ Undo last change" });
    const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
    const openCoach = () =>
      view.planner.getByRole("button", { name: "Ask LoadLens", exact: true }).click();
    const groceries = task("groceries", 60, { title: "Groceries" });
    const essay = task("essay", 300, { title: "Essay" });
    await openSavedWeek(app, savedAt(NOW, { tasks: [groceries, essay] }));
    await openCoach();
    await drawer.getByRole("textbox", { name: "Message LoadLens Coach" }).fill("Delete the groceries.");
    await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    await page.getByRole("group", { name: "Proposal actions" }).getByRole("button", { name: "Apply", exact: true }).click();
    await undo.waitFor();
    await drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    const before = await lastSavedWeek(app);

    await view.planner.getByRole("button", { name: "Plan with AI", exact: true }).click();
    const marker = page.getByTestId("ai-plan-marker").getByRole("status");
    await marker.getByText("An AI plan is on its way.").waitFor();
    await view.nextWeek.click();
    await marker.getByText(/^You changed what is on screen before the AI plan was ready/).waitFor();
    assert.doesNotMatch(await marker.innerText(), /on its way/);
    await openCoach();
    await drawer.waitFor();
    assert.equal(await undo.count(), 0);
    await drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();

    release();
    assert.deepEqual(await lastSavedWeek(app), before);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a deadline that is planned this week is not offered again to the next one", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const calendar = importScreen(app);
    const view = screen(app);
    const homework = task("imported-1", 120, {
      title: "Problem set 9 [CHEM 101]",
      deadlineAt: at("2026-12-29", "23:59"),
      source: { kind: "calendar", label: "Calendar", externalId: "event-assignment-9", externalTime: at("2026-12-29", "23:59") },
    });
    await openSavedWeek(app, savedAt(NOW, { tasks: [homework], drafts: [draft("quiz", "Quiz", at(SUNDAY, "17:00"))] }));
    await view.nextWeek.click();
    await calendar.open();
    const recital = ["UID:recital@home", "DTSTART:20261230T000000Z", "DTEND:20261230T010000Z", "SUMMARY:Recital"];
    await calendar.file.setInputFiles(icsFile(
      // The calendar has moved the deadline by a day, and its work is all done by then.
      problemSet("20261230"),
      ["UID:event-assignment-12", "DTSTART;VALUE=DATE:20270101", "SUMMARY:Lab report"],
      recital,
    ));
    await calendar.summary.getByText(
      "Tick what should enter your week of December 28 – January 3. 1 entry of it is in your planner already.",
    ).waitFor();
    assert.deepEqual(await calendar.offers("Events"), [[true, "Recital | Tue 6:00 PM–7:00 PM"]]);
    assert.deepEqual((await calendar.offers("Deadlines")).map(([, text]) => text), ["Lab report | Due Fri, Jan 1, 2027, 11:59 PM"]);
    await calendar.add.click();
    await calendar.dialog.waitFor({ state: "detached" });
    const stored = await lastSavedWeek(app);
    assert.deepEqual(stored.coreFixedEvents.map(({ title }) => title), ["Statistics", "Dentist"]);
    assert.deepEqual(stored.nextWeek?.coreFixedEvents.map(({ title }) => title), ["Statistics", "Recital"]);
    // A deadline without an estimate belongs to both weeks, unless next week is too late for it.
    assert.deepEqual(stored.drafts.map(({ title }) => title), ["Quiz", "Lab report"]);
    assert.equal(await calendar.drafts.count(), 1);
    await view.thisWeek.click();
    assert.equal(await calendar.drafts.count(), 2);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a draft due this week waits only there, and one with an estimate joins the week on screen", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    const calendar = importScreen(app);
    await openSavedWeek(app, savedAt(NOW, {
      tasks: [],
      drafts: [draft("quiz", "Quiz", at(SUNDAY, "17:00")), draft("report", "Lab report", at("2027-01-01", "17:00"))],
    }));
    assert.equal(await calendar.drafts.count(), 2);
    await view.nextWeek.click();
    assert.equal(await calendar.drafts.count(), 1);
    await calendar.drafts.getByLabel("Estimated hours").fill("2");
    await calendar.drafts.getByRole("button", { name: "Confirm estimate and replan" }).click();
    await calendar.drafts.waitFor({ state: "detached" });
    assert.ok(holds(await view.grid(), "Lab report"));
    const stored = await lastSavedWeek(app);
    assert.deepEqual(stored.drafts.map(({ id }) => id), ["quiz"]);
    assert.deepEqual([stored.tasks, stored.nextWeek?.tasks.map(({ id }) => id)], [[], ["report"]]);
    await view.thisWeek.click();
    assert.equal(await calendar.drafts.count(), 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a planned next week counts as the student's work, also when this week is empty", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const { page } = app;
    const view = screen(app);
    const demo = view.planner.getByRole("button", { name: "Load demo week" });
    await demo.waitFor();
    await view.nextWeek.click();
    // The demo week would take the place of the current one.
    const empty = view.planner.getByRole("region", { name: "Bring in your calendar, or add a task" });
    await empty.getByText("Next week is empty").waitFor();
    assert.equal(await demo.count(), 0);
    await view.addTask("Packing", "60", "2026-12-29T17:00");
    await empty.waitFor({ state: "detached" });
    await view.thisWeek.click();
    await view.planner.getByRole("region", { name: "Set up your week in four steps" }).getByText("Your week is empty").waitFor();
    assert.equal(await empty.count(), 0);
    assert.equal(await demo.count(), 0);
    await view.planner.getByRole("region", { name: "Keep your week and the next one in a file" }).waitFor();

    await app.idle();
    const questions: string[] = [];
    page.on("dialog", (dialog) => {
      questions.push(dialog.message());
      void dialog.accept();
    });
    await page.getByRole("button", { name: "Reset weekly data" }).click();
    await demo.waitFor();
    assert.deepEqual(questions, ["Delete your saved week and the next one and start again? This cannot be undone."]);

    // The demo week has set dates, and no week after them.
    await demo.click();
    await demo.waitFor({ state: "detached" });
    assert.equal(await view.choice.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the verdict on a week names the deadlines that it leaves out, each week its own", async () => {
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    const quiz = draft("quiz", "Quiz", at(SUNDAY, "17:00"));
    const lab = draft("lab", "Lab report", at(SUNDAY, "23:59"));
    const survey = draft("survey", "Survey", at(NEXT_MONDAY, "12:00"));
    const later = draft("project", "Project", DUE_LATER);
    const reading = task("reading", 60, { title: "Reading" });
    await openSavedWeek(app, savedAt(NOW, { coreFixedEvents: [], tasks: [reading], drafts: [quiz, lab, survey, later] }));
    const fits = "All must-do and should-do work fits while preserving your protected capacity.";
    assert.deepEqual(await view.verdict(), [
      "Feasible so far", `${fits} 2 deadlines this week wait for your estimates and are not counted yet.`,
    ]);
    await view.nextWeek.click();
    assert.deepEqual(await view.verdict(), [
      "Not known yet",
      "1 deadline next week waits for your estimate. LoadLens can answer once it knows how long it takes.",
    ]);

    // What does not fit stays the first thing to say.
    const clash = [dentist, { ...dentist, id: "advising", title: "Advising" }].map((event) => ({
      ...event, startAt: at(SUNDAY, "10:00"), endAt: at(SUNDAY, "11:00"),
    }));
    await openSavedWeek(app, savedAt(NOW, { coreFixedEvents: clash, tasks: [], drafts: [quiz] }));
    assert.deepEqual(await view.verdict(), [
      "Needs a change",
      "Some of your events overlap, so you cannot make them all. 1 deadline this week waits for your estimate and is not counted yet.",
    ]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
