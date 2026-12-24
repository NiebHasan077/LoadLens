import assert from "node:assert/strict";
import test from "node:test";
import { openApp, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import {
  chemistry,
  icsFile,
  icsText,
  importScreen,
  LAB,
  LAB_REPORT,
  problemSet,
  SURVEY,
  TUESDAY_MORNING,
} from "./helpers/calendar-import.ts";
import { at, FRIDAY } from "./helpers/december-week.ts";
import { stubFetch } from "./helpers/provider-harness.ts";
import { lastSavedWeek } from "./helpers/saved-week.ts";

// These tests connect a Canvas calendar in the built app in Chromium, so run
// `pnpm build` first. A stand-in answers for Canvas.

const SECRET = "user_Ab3dEf6hIj9kLm2n";
const FEED = `https://school.instructure.com/feeds/calendars/${SECRET}.ics`;

/** Opens the app next to a Canvas that answers what `canvas.answer` says at the time. */
async function openWithCanvas(...events: string[][]) {
  const canvas = {
    answer: (): Response | Promise<Response> => new Response(null, { status: 503 }),
    holds(...held: string[][]) {
      canvas.answer = () => new Response(icsText(...held), { headers: { "content-type": "text/calendar" } });
    },
  };
  canvas.holds(...events);
  const stub = stubFetch(() => canvas.answer());
  try {
    const app = await openApp(TUESDAY_MORNING);
    const close = async () => {
      stub.restore();
      await app.close();
    };
    return { app, calls: stub.calls, canvas, close };
  } catch (error) {
    stub.restore();
    throw error;
  }
}

function canvasScreen(app: OpenApp) {
  const view = importScreen(app);
  const button = (name: string) => view.dialog.getByRole("button", { name, exact: true });
  const link = view.dialog.getByLabel("Canvas calendar link");
  return {
    ...view,
    link,
    button,
    async connect(url = FEED) {
      await link.fill(url);
      await button("Connect").click();
    },
    async update() {
      await view.planner.getByRole("button", { name: "Update from Canvas" }).click();
      await view.dialog.waitFor();
    },
    async closed() {
      await view.dialog.waitFor({ state: "detached" });
    },
    kept: () => app.page.evaluate(() => localStorage.getItem("loadlens-canvas")),
  };
}

test("a connected Canvas calendar is read as the dialog opens, and its link stays in the browser", async () => {
  const { app, calls, canvas, close } = await openWithCanvas(chemistry("09"), LAB, problemSet("20261223"), SURVEY);
  try {
    const { page } = app;
    const view = canvasScreen(app);
    await view.open();
    // What is pasted by mistake goes nowhere.
    await view.connect("correct horse battery staple");
    await view.problem.getByText("This is not the link to a Canvas calendar.").waitFor();
    assert.ok(!JSON.stringify(app.requests).includes("battery"));

    await view.link.fill(FEED.replace("https:", "webcal:"));
    await view.link.press("Enter");
    await view.summary.getByText("Tick what should enter your week of December 21–27.").waitFor();
    assert.equal(await view.problem.count(), 0);
    assert.equal(await view.link.inputValue(), "https://school.instructure.com/…");
    assert.ok(await view.link.evaluate((field) => field === document.activeElement), "the focus is lost");
    await view.row("Course survey").uncheck();
    await view.add.click();
    await view.closed();
    const first = await lastSavedWeek(app);
    assert.deepEqual(first.coreFixedEvents.map(({ title }) => title), ["CHEM 101", "CHEM 101", "CHEM 101", "Organic Lab"]);
    assert.deepEqual(first.drafts.map(({ title }) => title), ["Problem set 9 [CHEM 101]"]);

    // The teacher gives more time and another deadline. One click shows both.
    canvas.holds(chemistry("09"), LAB, problemSet("20261225"), SURVEY, LAB_REPORT);
    await page.reload();
    await waitUntilLoaded(page);
    await view.update();
    await view.summary.getByText("4 entries of it are in your planner already.").waitFor();
    assert.deepEqual(await view.offers("Moved in your calendar"), [
      [true, "Problem set 9 [CHEM 101] | Now Fri, Dec 25, 11:59 PM, before Wed, Dec 23, 11:59 PM"],
    ]);
    const deadlines = [
      [false, "Course survey | Due Sat, Dec 26, 12:00 PM | You left this out or deleted it before"],
      [false, "Lab report | Due Wed, Dec 30, 11:59 PM"],
    ];
    assert.deepEqual(await view.offers("Deadlines"), deadlines);
    await view.add.click();
    await view.closed();
    const second = await lastSavedWeek(app);
    assert.deepEqual(second.drafts.map(({ deadlineAt }) => deadlineAt), [at(FRIDAY, "23:59")]);

    // An update in between does not end what was decided before it.
    await view.update();
    await view.summary.getByText("5 entries of it are in your planner already.").waitFor();
    assert.deepEqual(await view.offers("Deadlines"), deadlines);

    const asked = { method: "POST", path: "/api/canvas-feed", body: JSON.stringify({ link: FEED }) };
    assert.deepEqual(app.requests.filter((request) => JSON.stringify(request).includes(SECRET)), [asked, asked, asked]);
    assert.deepEqual(calls.map(({ url }) => url), [FEED, FEED, FEED]);
    assert.ok(!JSON.stringify(second).includes(SECRET));
    assert.ok(!(await page.content()).includes(SECRET));
    assert.ok((await view.kept())?.includes(FEED));
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("a student can leave out all that Canvas suggests, and a reset week is offered it again", async () => {
  const { app, calls, close } = await openWithCanvas(SURVEY, LAB_REPORT);
  try {
    const { page } = app;
    const view = canvasScreen(app);
    await view.open();
    await view.connect();
    await view.row("Course survey").uncheck();
    await view.button("Leave these out").click();
    await view.closed();
    assert.equal(await view.drafts.count(), 0);

    await view.update();
    const survey = "Course survey | Due Sat, Dec 26, 12:00 PM";
    const labReport = [false, "Lab report | Due Wed, Dec 30, 11:59 PM"];
    await view.row("Course survey").waitFor();
    assert.deepEqual(await view.offers("Deadlines"), [[false, `${survey} | You left this out or deleted it before`], labReport]);
    // Now nothing has a tick from the start, so there is nothing to leave out.
    await view.add.click();
    await view.problem.getByText("Tick what should enter your week.").waitFor();
    await view.button("Cancel").click();

    await Promise.all([
      page.waitForEvent("load"),
      page.getByRole("button", { name: "Reset weekly data" }).click(),
    ]);
    await waitUntilLoaded(page);
    await view.update();
    await view.row("Course survey").waitFor();
    assert.deepEqual(await view.offers("Deadlines"), [[true, survey], labReport]);
    await view.button("Cancel").click();

    // The demo week takes no calendar, so none is read for it.
    await view.planner.getByRole("button", { name: "Load demo week" }).click();
    await view.update();
    await view.dialog.getByText("This is the demo week").waitFor();
    await app.idle();
    assert.equal(calls.length, 3);
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("a link without a calendar behind it connects nothing, and a file still works", async () => {
  const { app, canvas, close } = await openWithCanvas();
  try {
    const view = canvasScreen(app);
    const webPage = (status: number) => () => new Response("<!DOCTYPE html><html></html>", { status });
    await view.open();
    canvas.answer = webPage(400);
    await view.connect();
    await view.problem.getByText("Canvas did not accept this link.").waitFor();
    assert.equal(await view.link.inputValue(), FEED, "the student can correct the link");
    canvas.answer = webPage(200);
    await view.button("Connect").click();
    await view.problem.getByText("What Canvas sent is not a calendar.").waitFor();
    assert.equal(await view.kept(), null);

    await view.file.setInputFiles(icsFile(SURVEY));
    await view.row("Course survey").waitFor();
    assert.equal(await view.problem.count(), 0);
    canvas.holds(LAB);
    await view.button("Connect").click();
    await view.row("Organic Lab").waitFor();
    assert.equal(await view.row("Course survey").count(), 0);
    assert.equal(await view.file.evaluate((field: HTMLInputElement) => field.files?.length), 0);

    // The planner behind the dialog and another tab know at once.
    await view.planner.getByText("Update from Canvas", { exact: true }).waitFor();
    const other = await app.openTab();
    await other.getByRole("button", { name: "Update from Canvas" }).waitFor();
    await view.button("Disconnect").click();
    assert.equal(await view.row("Organic Lab").count(), 0);
    assert.equal(await view.link.inputValue(), "");
    assert.ok(await view.link.evaluate((field) => field === document.activeElement), "the focus is lost");
    assert.equal(await view.kept(), null);
    await view.planner.getByText("Import calendar", { exact: true }).waitFor();
    await other.getByRole("button", { name: "Import calendar", exact: true }).waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("a file that is chosen while Canvas still answers is the one that counts", async () => {
  const { app, canvas, close } = await openWithCanvas(LAB);
  try {
    const view = canvasScreen(app);
    await view.open();
    await view.connect();
    await view.row("Organic Lab").waitFor();
    await view.button("Cancel").click();

    let answerNow = () => {};
    canvas.answer = () => new Promise((resolve) => {
      answerNow = () => resolve(new Response(icsText(LAB, problemSet("20261225"))));
    });
    await view.update();
    await view.summary.getByText("Reading your Canvas calendar…").waitFor();
    await view.file.setInputFiles(icsFile(SURVEY));
    await view.row("Course survey").waitFor();
    answerNow();
    await app.idle();
    assert.deepEqual(await view.offers("Deadlines"), [[true, "Course survey | Due Sat, Dec 26, 12:00 PM"]]);
    assert.equal(await view.row("Organic Lab").count(), 0);
    assert.equal(await view.problem.count(), 0, "the request that ended early is no failure");
    // It is the file that the student leaves out, and a file is offered whole each time.
    await view.row("Course survey").uncheck();
    await view.add.click();
    await view.problem.getByText("Tick what should enter your week.").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});
