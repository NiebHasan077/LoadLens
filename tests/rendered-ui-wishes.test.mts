import assert from "node:assert/strict";
import test from "node:test";
import type { AiPlanRequestBody } from "../lib/loadlens/ai-plan-request.ts";
import { startingWeek } from "../lib/loadlens/starting-week.ts";
import { type OpenApp, openApp, waitUntilLoaded } from "./helpers/browser-app.ts";
import { at, MONDAY, task, WEDNESDAY, week } from "./helpers/december-week.ts";
import { claudeReply, holdBack, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek } from "./helpers/saved-week.ts";
import { validSchedule, wishEntry } from "./helpers/schedule-reply.ts";

// A student writes what they would like of a plan, in the built app in
// Chromium, so run `pnpm build` first. The model is a stub that reads the
// wishes as a test says and gives a few blocks of the local plan another time.

const CLAUDE = { ANTHROPIC_API_KEY: "sk-ant-test" };

const WISHES = "No work before 9 AM. Groceries in the morning,\nand surprise me!";
const READ = [
  wishEntry("No work before 9 AM.", "not-before", { time: "09:00" }),
  wishEntry("Groceries in the morning", "task-time", { taskId: "groceries", partOfDay: "morning" }),
  wishEntry("surprise me", "other"),
];
/** Blocks of the demo week at other times: the first one helps a wish, the second goes against none. */
const MOVES = {
  "2026-09-17T08:00:00-05:00": "2026-09-17T16:00:00-05:00",
  "2026-09-19T12:00:00-05:00": "2026-09-19T15:00:00-05:00",
};
const MOVED = "This is the AI plan. 2 of 13 blocks start at another time than in the local plan.";

function planRequests(app: OpenApp) {
  return app.requests
    .filter(({ method, path }) => method === "POST" && path === "/api/claude/plan-proposal")
    .map(({ body }) => JSON.parse(body) as AiPlanRequestBody);
}

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const comparison = planner.locator("#plan-comparison");
  const marker = page.getByTestId("ai-plan-marker").getByRole("status");
  return {
    planner,
    comparison,
    fold: planner.getByText("Your wishes for the plan", { exact: true }),
    field: planner.getByRole("textbox", { name: "What would you like from your plan?" }),
    plan: planner.getByRole("button", { name: "Plan with these wishes" }),
    marker,
    /** What the marker above the calendar says about the AI plan. */
    lines: () => marker.locator("p").allInnerTexts(),
    /** The first rows of the comparison, cell by cell. */
    rows: async (count: number) => (await comparison.locator("tbody tr").evaluateAll(
      (rows) => rows.map((row) => [...row.children].map((cell) => (cell as HTMLElement).innerText)),
    )).slice(0, count),
  };
}

/** The text field of a week, filled in and left, so that the planner has the words. */
async function write({ field }: ReturnType<typeof screen>, words: string) {
  await field.fill(words);
  await field.blur();
}

test("a student's wishes go with the request, and LoadLens says which of them the AI plan meets", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  let app: OpenApp | null = null;
  const { held, release } = holdBack();
  const fetchStub = stubFetch(async () => {
    await held;
    return claudeReply({ ...validSchedule(planRequests(app!)[0].input, MOVES), wishes: READ });
  });
  try {
    app = await openApp();
    const { page } = app;
    const view = screen(app);
    assert.equal(await view.field.isVisible(), false);
    await view.fold.click();
    assert.equal(await view.plan.isDisabled(), true);
    await view.field.fill(`${WISHES}  \n`);
    await view.plan.click();
    await view.marker.getByText("An AI plan is on its way.").waitFor();
    // Pressed again while the AI works, the button asks for nothing more, whatever the words.
    for (const words of ["Be kind", `${WISHES}  \n`]) {
      await view.field.fill(words);
      await view.plan.press("Enter");
    }
    release();
    await view.marker.getByText(MOVED).waitFor();
    assert.deepEqual(planRequests(app).map(({ alternativeRequest, wishes }) => [alternativeRequest, wishes]), [[0, WISHES]]);
    assert.equal(await view.plan.evaluate((button) => button === document.activeElement), true);

    const answered = `${MOVED} 1 of your 3 wishes is met.`;
    assert.deepEqual(await view.lines(), [answered]);
    assert.deepEqual(await view.rows(3), [
      ["“No work before 9 AM”\nNo work before 9:00 AM", "Met", "1h against it"],
      ["“Groceries in the morning”\nGroceries before 12 PM", "1h 30m against it", "1h 30m against it"],
      ["Blocks outside 9 AM to 8 PM", "2", "3"],
    ]);
    await view.comparison.getByText(
      "LoadLens cannot plan for “surprise me”. It can plan for light or free days, hours without work, and a time of day for a task.",
    ).waitFor();
    assert.deepEqual(await view.comparison.getByRole("listitem").allInnerTexts(), [
      "Grade weekly lab submissions (1h): Thu 4:00 PM instead of Thu 8:00 AM. Helps with “No work before 9 AM”. Now within 9 AM to 8 PM.",
      "Groceries (1h 30m): Sat 3:00 PM instead of Sat 12:00 PM. Comes later.",
    ]);

    // Other words leave the plan as it is, and say that it does not know them. The
    // planner takes them when the student pauses, or at once when they leave the field.
    const changed = `${MOVED} You have changed your wishes since it was made.`;
    await view.field.fill("No work before 10 AM");
    await view.marker.getByText(changed).waitFor();
    for (const [words, line] of [[WISHES, answered], ["", changed], [WISHES, answered]]) {
      await write(view, words);
      assert.deepEqual(await view.lines(), [line]);
    }

    // The words are saved with the week, and with the plan what was read of them.
    const { plan, wishes } = await lastSavedWeek(app);
    assert.deepEqual([wishes, plan.wishes?.inWords, plan.wishes?.read.length], [WISHES, WISHES, 3]);
    await page.reload();
    await view.marker.getByText(answered).waitFor();
    assert.equal(await view.field.inputValue(), WISHES);
    assert.deepEqual(app.errors, []);
  } finally {
    release();
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("asked again with the same wishes the AI makes another plan, and with other ones a first plan for those", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  let app: OpenApp | null = null;
  const fetchStub = stubFetch(() => {
    const { alternativeRequest, input, wishes } = planRequests(app!).at(-1)!;
    const another = { "2026-09-14T12:45:00-05:00": "2026-09-14T19:00:00-05:00" };
    const read = wishes.startsWith("No work") ? [wishEntry(wishes, "not-before", { time: "09:00" })] : [];
    return claudeReply({ ...validSchedule(input, alternativeRequest ? { ...MOVES, ...another } : MOVES), wishes: read });
  });
  try {
    app = await openApp();
    const view = screen(app);
    const another = view.planner.getByRole("button", { name: "Try another AI plan" });
    await view.fold.click();
    await write(view, "No work before 9 AM");
    await view.plan.click();
    await view.marker.getByText(`${MOVED} Your wish is met.`).waitFor();
    await view.plan.click();
    await view.marker.getByText("3 of 13 blocks start at another time than in the local plan. Your wish is met.").waitFor();
    await write(view, "Be kind");
    await another.click();
    await view.marker.getByText(`${MOVED} The AI found no wish in what you wrote.`).waitFor();
    await write(view, " ");
    await another.click();
    await view.marker.getByText(MOVED, { exact: true }).waitFor();
    assert.deepEqual(
      planRequests(app).map(({ alternativeRequest, previousPlanBlocks, wishes }) =>
        [wishes, alternativeRequest, previousPlanBlocks.length]),
      [["No work before 9 AM", 0, 0], ["No work before 9 AM", 1, 13], ["Be kind", 0, 0], ["", 0, 0]],
    );
    assert.deepEqual((await view.rows(1))[0][0], "Blocks outside 9 AM to 8 PM");
    assert.deepEqual(app.errors, []);
  } finally {
    await app?.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("wishes are kept however quickly the student reloads the page after typing them", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const app = await openApp();
  try {
    const { field, fold } = screen(app);
    await app.idle();
    await fold.click();
    await field.fill("Keep Friday light");
    await app.page.reload();
    await waitUntilLoaded(app.page);
    assert.equal(await field.inputValue(), "Keep Friday light");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreEnvironment();
  }
});

test("each week has its own wishes, and there is a field for them only where an AI could read them", async () => {
  const saved = startingWeek({
    settings: week([]).settings,
    coreFixedEvents: [],
    routineExceptions: {},
    tasks: [
      task("essay", 600, { title: "Essay" }),
      task("paper", 240, { title: "Term paper", earliestStartAt: at("2026-12-28", "08:00"), deadlineAt: at("2027-01-08", "17:00") }),
    ],
    drafts: [],
  }, Date.parse(at(MONDAY, "08:00")));
  for (const settings of [CLAUDE, {}]) {
    const restoreEnvironment = withEnvironment(settings);
    const app = await openApp({ now: at(WEDNESDAY, "10:07"), start: "new" });
    try {
      const view = screen(app);
      // Without any work there is nothing to plan.
      assert.equal(await view.fold.count(), 0);
      await openSavedWeek(app, saved);
      if (settings !== CLAUDE) {
        assert.equal(await view.fold.count(), 0);
        continue;
      }
      await view.fold.click();
      await view.field.fill("Keep Friday light");
      await view.planner.getByRole("button", { name: "Next week" }).click();
      assert.equal(await view.field.isVisible(), false);
      await view.fold.click();
      assert.equal(await view.field.inputValue(), "");
      await view.field.fill("No work on Sunday");
      await view.planner.getByRole("button", { name: "This week" }).click();
      assert.deepEqual([await view.field.isVisible(), await view.field.inputValue()], [true, "Keep Friday light"]);
      const { nextWeek, wishes } = await lastSavedWeek(app);
      assert.deepEqual([wishes, nextWeek?.wishes], ["Keep Friday light", "No work on Sunday"]);
      assert.deepEqual(app.errors, []);
    } finally {
      await app.close();
      restoreEnvironment();
    }
  }
});
