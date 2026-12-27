import assert from "node:assert/strict";
import test from "node:test";
import { eventually, openApp, type OpenApp } from "./helpers/browser-app.ts";
import { at, DECEMBER_WEEK, FRIDAY, MONDAY, task, THURSDAY, WEDNESDAY } from "./helpers/december-week.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests click through the Weekly Planner of the built app in Chromium,
// so run `pnpm build` first. Only the test of the task parser has an AI, a stub.

const STATE = "/api/planner-state?scope=weekly";

type SavedWeek = {
  tasks: { id: string; title: string; estimatedMinutes: number; priority: string; splitting: { allowed: boolean } }[];
  plan: { blocks: { taskId: string; startAt: string; endAt: string }[] };
};

/** The saved weeks the planner sent, oldest first. */
function savedWeeks(app: OpenApp) {
  return app.requests
    .filter((request) => request.method === "PUT" && request.path === STATE)
    .map((request) => (JSON.parse(request.body) as { state: SavedWeek }).state);
}

/** Waits for a save after the first `after` ones that `matches`, and returns it. */
async function waitForSave(app: OpenApp, after: number, matches: (week: SavedWeek) => boolean) {
  const week = await eventually(
    () => savedWeeks(app).slice(after).find(matches),
    "the planner never saved the change",
  );
  await app.idle();
  return week;
}

test("the task editor deletes only tasks the student entered, and the week is replanned without them", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const editor = page.getByRole("dialog");
    const groceries = page.getByRole("button", { name: /^Groceries, .* task$/ });
    const algorithms = page.getByRole("button", { name: /^Algorithms problem set, .* task$/ });
    assert.ok((await groceries.count()) > 0, "the demo week places the Groceries task");
    assert.ok((await algorithms.count()) > 0, "the demo week places the Canvas assignment");
    const placed = page
      .getByRole("region", { name: "Planning metrics" })
      .locator("article", { hasText: "Flexible work placed" })
      .locator("strong");
    const placedBefore = await placed.textContent();

    // A task imported from Canvas cannot be deleted in the editor.
    await algorithms.first().click();
    await editor.getByRole("button", { name: "Save task and replan" }).waitFor();
    assert.equal(await editor.getByRole("button", { name: /^Delete / }).count(), 0);
    await editor.getByRole("button", { name: "Cancel" }).click();
    await editor.waitFor({ state: "detached" });

    // A task the student entered can.
    await groceries.first().click();
    const remove = editor.getByRole("button", { name: "Delete Groceries" });
    await remove.waitFor();
    assert.equal((await remove.textContent())?.trim(), "Delete task");
    await remove.click();
    await editor.waitFor({ state: "detached" });

    // The week is planned again without it: none of its blocks stay on the
    // grid, the other tasks keep theirs, and the plan's own totals no longer
    // count it. The grid alone would hide the blocks of a task that is gone
    // even from a plan that was never rebuilt.
    await groceries.first().waitFor({ state: "detached" });
    assert.equal(await groceries.count(), 0);
    assert.ok((await algorithms.count()) > 0);
    const placedAfter = await placed.textContent();
    assert.notEqual(placedAfter, placedBefore, `flexible work placed stayed at ${placedBefore}`);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a task added in the Weekly Planner is planned into the week, saved, and still there after a reload", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    const blocks = page.getByRole("button", { name: /^Write lab report, .* task$/ });
    assert.equal(await blocks.count(), 0);
    const placed = page
      .getByRole("region", { name: "Planning metrics" })
      .locator("article", { hasText: "Flexible work placed" })
      .locator("strong");
    const placedBefore = await placed.textContent();
    const savesBefore = savedWeeks(app).length;

    await page.getByTestId("weekly-planner").getByRole("button", { name: "+ Add task" }).click();
    const dialog = page.getByRole("dialog", { name: "Add task and replan" });
    await dialog.getByLabel("Task name").fill("Write lab report");
    await dialog.getByLabel("Duration (minutes)").fill("90");
    await dialog.getByLabel("Priority").selectOption("must");

    // Rules the browser cannot check itself stop the form and change
    // nothing: a minimum block longer than the task, more work than a task
    // may hold, a name of spaces only, and a deadline that is not after the start.
    const refusal = async () => {
      await dialog.getByRole("button", { name: "Confirm task and replan" }).click();
      return dialog.getByRole("alert").textContent();
    };
    await dialog.getByLabel("Can be split?").selectOption("true");
    await dialog.getByLabel("Minimum block (minutes)").fill("120");
    assert.equal(await refusal(), "Minimum block must be a 15-minute multiple no longer than the task.");
    await dialog.getByLabel("Duration (minutes)").fill("1455");
    assert.match((await refusal()) ?? "", /^A task can take at most 1,440 minutes/);
    await dialog.getByLabel("Duration (minutes)").fill("90");
    await dialog.getByLabel("Can be split?").selectOption("false");
    await dialog.getByLabel("Task name").fill("   ");
    assert.equal(await refusal(), "Give the task a name.");
    await dialog.getByLabel("Task name").fill(" Write lab report ");
    const earliestStart = await dialog.getByLabel("Earliest start").inputValue();
    await dialog.getByLabel("Earliest start").fill(await dialog.getByLabel("Deadline").inputValue());
    assert.equal(await refusal(), "The deadline must be after the earliest start.");
    await app.idle();
    assert.equal(await blocks.count(), 0);
    assert.equal(savedWeeks(app).length, savesBefore);

    // Confirmed, the task is planned into the week in one 90-minute block,
    // as it may not be split, and the dialog closes.
    await dialog.getByLabel("Earliest start").fill(earliestStart);
    await dialog.getByRole("button", { name: "Confirm task and replan" }).click();
    await dialog.waitFor({ state: "detached" });
    await blocks.first().waitFor();
    assert.equal(await blocks.count(), 1);
    assert.match((await blocks.first().getAttribute("aria-label")) ?? "", /, must task$/);
    assert.notEqual(await placed.textContent(), placedBefore, `flexible work placed stayed at ${placedBefore}`);

    // The saved week holds the task as entered and its one block.
    const saved = await waitForSave(app, savesBefore, (week) => week.tasks.some((task) => task.title === "Write lab report"));
    const task = saved.tasks.find((entry) => entry.title === "Write lab report");
    assert.ok(task);
    assert.equal(task.estimatedMinutes, 90);
    assert.equal(task.priority, "must");
    assert.deepEqual(task.splitting, { allowed: false });
    const taskBlocks = saved.plan.blocks.filter((block) => block.taskId === task.id);
    assert.equal(taskBlocks.length, 1);
    assert.equal(Date.parse(taskBlocks[0].endAt) - Date.parse(taskBlocks[0].startAt), 90 * 60_000);

    // A reload brings the task and its block back.
    await page.reload();
    await page.getByText("Changes saved").waitFor();
    await blocks.first().waitFor();
    assert.equal(await blocks.count(), 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a task added after a delete gets an id of its own, so deleting it leaves the other added task", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await page.getByText("Changes saved").waitFor();
    await app.idle();
    const editor = page.getByRole("dialog");
    async function addTask(title: string) {
      await page.getByTestId("weekly-planner").getByRole("button", { name: "+ Add task" }).click();
      const dialog = page.getByRole("dialog", { name: "Add task and replan" });
      await dialog.getByLabel("Task name").fill(title);
      await dialog.getByLabel("Duration (minutes)").fill("30");
      await dialog.getByLabel("Can be split?").selectOption("false");
      await dialog.getByRole("button", { name: "Confirm task and replan" }).click();
      await dialog.waitFor({ state: "detached" });
    }
    async function deleteTask(title: string) {
      await page.getByRole("button", { name: new RegExp(`^${title}, .* task$`) }).first().click();
      await editor.getByRole("button", { name: `Delete ${title}` }).click();
      await editor.waitFor({ state: "detached" });
    }
    const first = page.getByRole("button", { name: /^First errand, .* task$/ });

    // Deleting a task between two additions once gave the second task the
    // first one's id, and deleting the second then took the first with it.
    await addTask("First errand");
    await deleteTask("Groceries");
    await addTask("Second errand");
    const savesBefore = savedWeeks(app).length;
    await deleteTask("Second errand");
    const saved = await waitForSave(app, savesBefore, (week) => !week.tasks.some((task) => task.title === "Second errand"));
    const ids = saved.tasks.map((task) => task.id);
    assert.deepEqual(ids, [...new Set(ids)], "every task in the saved week has its own id");
    assert.ok(saved.tasks.some((task) => task.title === "First errand"), "the first added task is still saved");
    assert.ok((await first.count()) > 0, "the first added task is still on the grid");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("no field of the Add task form covers another or leaves its card, at any window width", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    await page.getByTestId("weekly-planner").getByRole("button", { name: "+ Add task" }).click();
    const form = page.getByRole("dialog", { name: "Add task and replan" });
    await form.getByLabel("Can be split?").selectOption("true");
    // At its own text size, and at the larger one that a reader can set in the browser.
    for (const textSize of ["10px", "16px"]) {
      await page.evaluate((size) => {
        const style = new CSSStyleSheet();
        style.replaceSync(`input, select { font-size: ${size} !important; }`);
        document.adoptedStyleSheets = [style];
      }, textSize);
      for (const width of [1600, 1280, 1000, 821, 700, 390]) {
        await page.setViewportSize({ width, height: 900 });
        // The card cuts off what sticks out of it.
        const misplaced = await form.locator(".task-composer").evaluate((card) => {
          const { right } = card.getBoundingClientRect();
          const boxes = [...card.querySelectorAll("input, select")].map((field) => field.getBoundingClientRect());
          return boxes.filter((box) => box.right > right || boxes.some((other) =>
            other !== box
            && other.left < box.right && box.left < other.right
            && other.top < box.bottom && box.top < other.bottom)).length;
        });
        assert.equal(misplaced, 0, `${misplaced} fields cover another or leave the card at ${width} pixels with ${textSize} text`);
      }
    }
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a deadline that the student describes without an hour gets one, and the form says so until they change it", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    draft: {
      title: "Study for the exam",
      earliestStartAt: null,
      deadline: { date: THURSDAY, time: null, partOfDay: "morning", doneBy: "start" },
      estimatedMinutes: 180,
      priority: null,
      splittingAllowed: null,
      minimumBlockMinutes: null,
      preferredLocation: null,
    },
    explicitFields: ["title", "deadline", "estimatedMinutes"],
  }));
  const app = await openApp({ now: at(MONDAY, "07:00") });
  try {
    const { page } = app;
    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, { tasks: [] }));
    await page.getByTestId("weekly-planner").getByRole("button", { name: "+ Add task" }).click();
    const form = page.getByRole("dialog", { name: "Add task and replan" });
    const deadline = form.getByLabel("Deadline");
    const note = form.getByText("You gave no hour");
    assert.equal(await note.count(), 0);
    await form.getByLabel("Task description").fill("Study for the exam for three hours before Thursday morning");
    await form.getByRole("button", { name: "Parse into editable fields" }).click();
    await note.waitFor();
    assert.equal(await deadline.inputValue(), `${THURSDAY}T08:00`);
    assert.equal(await note.textContent(), "You gave no hour, so LoadLens put in the start of that morning. Check it.");
    assert.equal(await deadline.getAttribute("aria-describedby"), await note.getAttribute("id"));
    // The note stands below its field, so the fields beside it stay in line.
    const topOf = (label: string) => form.getByLabel(label).evaluate((field) => field.getBoundingClientRect().top);
    assert.equal(await topOf("Deadline"), await topOf("Earliest start"));

    await deadline.fill(`${WEDNESDAY}T18:00`);
    await note.waitFor({ state: "detached" });
    assert.equal(await deadline.getAttribute("aria-describedby"), null);
    assert.equal(await deadline.inputValue(), `${WEDNESDAY}T18:00`);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a task that got no time opens from What needs attention, to be changed or deleted without AI", async () => {
  const app = await openApp({ now: at(MONDAY, "07:00") });
  try {
    const { page } = app;
    const editor = page.getByRole("dialog", { name: "Edit task and replan" });
    const onGrid = (title: string) => page.getByRole("button", { name: new RegExp(`^${title}, .* task$`) });
    const edit = (title: string) => page.getByRole("button", { name: `Edit ${title}`, exact: true });
    // Monday has two hours before 10 AM, so neither task gets a block to click.
    const dueEarly = { deadlineAt: at(MONDAY, "10:00"), splitting: { allowed: false } } as const;
    const fileName = "CHEM2100_lab_report_group_seven_final_version_for_submission.docx";
    // What can wait is listed too, after what cannot, whatever its priority.
    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, {
      tasks: [
        task("Thesis", 60, { earliestStartAt: at("2026-12-28", "08:00"), deadlineAt: at("2027-01-08", "17:00") }),
        task("Book club", 150, { ...dueEarly, priority: "could" }),
      ],
    }));
    assert.deepEqual(await page.locator(".attention-list p").allTextContents(), [
      "2h 30m cannot fit before its deadline.",
      "1h can wait until the week after.",
    ]);

    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, {
      tasks: [task("Club poster", 150, dueEarly), task(fileName, 150, dueEarly)],
    }));
    for (const title of ["Club poster", fileName]) {
      assert.equal(await onGrid(title).count(), 0);
      await edit(title).click();
      assert.equal(await editor.getByLabel("Title").inputValue(), title);
      await editor.getByRole("button", { name: "Cancel" }).click();
    }
    // The name has no place to break, and must not push its button off the page.
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);

    // 150 minutes cannot be blocks of 90 to 120, so that split would never get any time.
    await edit("Club poster").click();
    await editor.getByLabel("Complete by").fill(`${FRIDAY}T17:00`);
    await editor.getByLabel("Can be split?").selectOption("true");
    await editor.getByLabel("Minimum block (minutes)").fill("90");
    await editor.getByRole("button", { name: "Save task and replan" }).click();
    assert.match((await editor.getByRole("alert").textContent()) ?? "", /a minimum block of 75 minutes or less/);
    await editor.getByLabel("Minimum block (minutes)").fill("75");
    await editor.getByRole("button", { name: "Save task and replan" }).click();
    await onGrid("Club poster").first().waitFor();
    assert.equal(await edit("Club poster").count(), 0);

    await edit(fileName).click();
    await editor.getByRole("button", { name: `Delete ${fileName}` }).click();
    await page.getByText("No required work is hidden").waitFor();

    const saved = await lastSavedWeek(app);
    assert.deepEqual(saved.tasks.map(({ title }) => title), ["Club poster"]);
    assert.deepEqual(saved.plan.unscheduled, []);
    assert.deepEqual(app.requests.filter(({ path }) => path.startsWith("/api/claude/")), []);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
