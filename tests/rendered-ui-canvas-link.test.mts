import assert from "node:assert/strict";
import test from "node:test";
import { focusedName, openApp, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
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
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek } from "./helpers/saved-week.ts";

// These tests connect a Canvas calendar in the built app in Chromium, so run
// `pnpm build` first. A stand-in answers for Canvas.

const SECRET = "user_Ab3dEf6hIj9kLm2n";
const FEED = `https://school.instructure.com/feeds/calendars/${SECRET}.ics`;
const WEDNESDAY_MORNING = "2026-12-23T15:07:00Z";
const THURSDAY_MORNING = "2026-12-24T15:07:00Z";

/** Opens the app next to a Canvas that answers what `canvas.answer` says at the time. */
async function openWithCanvas(...events: string[][]) {
  const canvas = {
    answer: (): Response | Promise<Response> => new Response(null, { status: 503 }),
    holds(...held: string[][]) {
      canvas.answer = () => new Response(icsText(...held), { headers: { "content-type": "text/calendar" } });
    },
  };
  canvas.holds(...events);
  const database = createFakeD1();
  /** What the server keeps, and whether it can do so just now. */
  const storage = {
    isBusy: false,
    links: () => database.sqlite.prepare("SELECT link FROM canvas_links").all().map(({ link }) => String(link)),
    prepare(sql: string) {
      if (storage.isBusy && sql.includes("canvas_links")) throw new Error("D1_ERROR: storage is busy");
      return database.prepare(sql);
    },
  };
  const restoreEnvironment = withEnvironment({ CANVAS_LINK_KEY: Buffer.alloc(32, 7).toString("base64") });
  const stub = stubFetch(() => canvas.answer());
  const restore = () => {
    stub.restore();
    restoreEnvironment();
  };
  try {
    const app = await openApp({ ...TUESDAY_MORNING, database: storage });
    const close = async () => {
      restore();
      await app.close();
    };
    return { app, calls: stub.calls, canvas, close, storage };
  } catch (error) {
    restore();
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
    /** The cards that the planner shows by itself. */
    news: view.planner.getByRole("region", { name: "Canvas has something new for your week" }),
    goneNews: view.planner.getByRole("region", { name: "Something in your week is gone from Canvas" }),
    refusal: view.planner.getByRole("region", { name: "LoadLens can no longer read your calendar" }),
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
    /** Opens the planner again, at this time when it is given. */
    async visit(now?: string) {
      await app.idle();
      if (now) await app.setTime(now);
      await app.page.reload();
      await waitUntilLoaded(app.page);
      await app.idle();
    },
  };
}

test("a connected Canvas calendar is read as the dialog opens, and its link is sent once and kept encrypted", async () => {
  const { app, calls, canvas, close, storage } = await openWithCanvas(chemistry("09"), LAB, problemSet("20261223"), SURVEY);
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
    await view.visit();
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

    const asked = app.requests.filter(({ method, path }) => method === "POST" && path === "/api/canvas-feed");
    assert.deepEqual(asked.map(({ body }) => body), [JSON.stringify({ link: FEED }), "{}", "{}"]);
    assert.equal(app.requests.filter((request) => JSON.stringify(request).includes(SECRET)).length, 1);
    assert.deepEqual(calls.map(({ url }) => url), [FEED, FEED, FEED]);
    const browser = await page.evaluate(() => `${JSON.stringify(localStorage)} ${document.documentElement.outerHTML}`);
    for (const place of [browser, JSON.stringify(second), JSON.stringify(storage.links())]) {
      assert.ok(!place.includes(SECRET), "the link is readable");
    }
    assert.equal(storage.links().length, 1);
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
    assert.equal(await view.undo.count(), 0, "nothing has changed in the week");
    // The week is as empty as before, but its calendar is here.
    await view.planner.getByText("✓ Step 1 done").waitFor();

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

    // What the student adds and takes back is no decision about it.
    await view.add.click();
    await view.told("LoadLens added 1 deadline.").waitFor();
    await view.undo.click();
    await view.update();
    await view.row("Course survey").waitFor();
    assert.deepEqual(await view.offers("Deadlines"), [[true, survey], labReport]);
    await view.button("Cancel").click();

    // The demo week takes no calendar, so none is read for it.
    await view.planner.getByRole("button", { name: "Load demo week" }).click();
    await view.update();
    await view.dialog.getByText("This is the demo week").waitFor();
    await app.idle();
    assert.equal(calls.length, 4);
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("a link without a calendar behind it connects nothing, and a file still works", async () => {
  const { app, canvas, close, storage } = await openWithCanvas();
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
    assert.deepEqual(storage.links(), []);

    await view.file.setInputFiles(icsFile(SURVEY));
    await view.row("Course survey").waitFor();
    assert.equal(await view.problem.count(), 0);
    canvas.holds(LAB);
    await view.button("Connect").click();
    await view.row("Organic Lab").waitFor();
    assert.equal(await view.row("Course survey").count(), 0);
    assert.equal(await view.file.evaluate((field: HTMLInputElement) => field.files?.length), 0);
    // The planner behind the dialog knows at once.
    await view.planner.getByText("Update from Canvas", { exact: true }).waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("disconnecting deletes the link, and says so when it could not", async () => {
  const { app, close, storage } = await openWithCanvas(LAB);
  try {
    const view = canvasScreen(app);
    await view.open();
    await view.connect();
    await view.row("Organic Lab").waitFor();
    const otherTab = canvasScreen({ ...app, page: await app.openTab() });

    storage.isBusy = true;
    await view.button("Disconnect").click();
    await view.problem.getByText("LoadLens could not delete the link just now. Try again in a minute.").waitFor();
    assert.equal(await view.link.inputValue(), "https://school.instructure.com/…");
    storage.isBusy = false;
    await view.button("Disconnect").click();
    await view.button("Connect").waitFor();
    assert.equal(await view.problem.count(), 0);
    assert.equal(await view.row("Organic Lab").count(), 0);
    assert.equal(await view.link.inputValue(), "");
    assert.ok(await view.link.evaluate((field) => field === document.activeElement), "the focus is lost");
    assert.deepEqual(storage.links(), []);
    await view.planner.getByText("Import calendar", { exact: true }).waitFor();

    // Another tab learns of it when it asks for the calendar.
    await otherTab.update();
    await otherTab.problem.getByText("LoadLens no longer has the link to your Canvas calendar.").waitFor();
    await otherTab.connect();
    await otherTab.row("Organic Lab").waitFor();
    assert.equal(storage.links().length, 1);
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
    assert.equal(await view.problem.count(), 0);
    // It is the file that the student leaves out, and a file is offered whole each time.
    await view.row("Course survey").uncheck();
    await view.add.click();
    await view.problem.getByText("Tick what should enter your week.").waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("once a day the planner looks for changes in Canvas, and offers what it finds", async () => {
  const { app, calls, canvas, close } = await openWithCanvas();
  try {
    const view = canvasScreen(app);
    await view.open();
    await view.connect();
    await view.summary.getByText("This calendar has no events in your week").waitFor();
    // The student has just seen the calendar, so today there is nothing to look for.
    canvas.holds(chemistry("09"), LAB, problemSet("20261225"), SURVEY, LAB_REPORT);
    await view.visit();
    assert.equal(calls.length, 1);
    assert.equal(await view.news.count(), 0);

    await view.visit(WEDNESDAY_MORNING);
    await view.news.getByText(
      "CHEM 101, Organic Lab, Problem set 9 [CHEM 101], and 1 more. Your week stays as it is until you decide.",
    ).waitFor();
    assert.equal(calls.length, 2);
    // It is one card at a time, and next week is another matter.
    const emptyWeek = view.planner.getByRole("region", { name: /^(Bring in your calendar|Set up your week)/ });
    assert.equal(await emptyWeek.count(), 0);
    await app.page.getByRole("button", { name: "Next week" }).click();
    await emptyWeek.waitFor();
    assert.equal(await view.news.count(), 0);
    await app.page.getByRole("button", { name: "This week" }).click();
    await view.news.waitFor();
    await app.idle();
    assert.equal(calls.length, 2);

    // The planner looks again on each visit until the student has reacted. Then it shows what it has at hand.
    await view.visit();
    await view.news.getByRole("button", { name: "See what is new" }).click();
    await view.row("Course survey").uncheck();
    await view.add.click();
    await view.closed();
    assert.equal(await view.news.count(), 0);
    const { coreFixedEvents, drafts } = await lastSavedWeek(app);
    assert.equal(coreFixedEvents.length, 4);
    assert.deepEqual(drafts.map(({ title }) => title), ["Problem set 9 [CHEM 101]"]);
    await view.visit();
    assert.equal(calls.length, 3);

    // What the student left out is no news the day after, and one look says so. What the teacher moves is news.
    await view.visit(THURSDAY_MORNING);
    await view.visit();
    assert.equal(calls.length, 4);
    assert.equal(await view.news.count(), 0);
    canvas.holds(problemSet("20261226"));
    await view.visit("2026-12-25T15:07:00Z");
    await view.news.getByRole("button", { name: "Not now" }).click();
    await view.news.waitFor({ state: "detached" });
    assert.equal(await focusedName(app.page), "Is this week actually doable?");
    await view.visit();
    assert.equal(calls.length, 5);
    assert.equal(await view.news.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("the daily look tells what Canvas has no longer, until the student has decided", async () => {
  const { app, calls, canvas, close } = await openWithCanvas(LAB, problemSet("20261225"), SURVEY);
  try {
    const view = canvasScreen(app);
    await view.open();
    await view.connect();
    await view.add.click();
    await view.closed();

    canvas.holds(problemSet("20261225"), SURVEY);
    await view.visit(WEDNESDAY_MORNING);
    await view.goneNews.getByText("No longer there: Organic Lab. Your week stays as it is until you decide.").waitFor();
    await view.goneNews.getByRole("button", { name: "See what is gone" }).click();
    assert.deepEqual(await view.offers("No longer in your calendar"), [[true, "Organic Lab | Thu 1:00 PM–3:50 PM"]]);
    // The student goes to the lab all the same, which settles it.
    await view.row("Organic Lab").uncheck();
    await view.button("Leave my week as it is").click();
    await view.closed();
    assert.equal(await view.goneNews.count(), 0);
    await view.visit(THURSDAY_MORNING);
    assert.equal(calls.length, 3);
    assert.equal(await view.news.count() + await view.goneNews.count(), 0);
    await view.update();
    const kept = [[false, "Organic Lab | Thu 1:00 PM–3:50 PM | You kept this before"]];
    assert.deepEqual(await view.offers("No longer in your calendar"), kept);
    await view.button("Cancel").click();
    // LoadLens has it again next week, where they keep it too.
    await app.page.getByRole("button", { name: "Next week" }).click();
    await view.update();
    assert.deepEqual(await view.offers("No longer in your calendar"), kept);
    await view.button("Cancel").click();
    await app.page.getByRole("button", { name: "This week" }).click();

    // Then one deadline takes the place of another.
    const readingLog = ["UID:event-assignment-12", "DTSTART:20261226T180000Z", "SUMMARY:Reading log"];
    canvas.holds(readingLog, SURVEY);
    await view.visit("2026-12-25T15:07:00Z");
    await view.news.getByText(
      "Reading log. No longer there: Problem set 9 [CHEM 101]. Your week stays as it is until you decide.",
    ).waitFor();
    await view.news.getByRole("button", { name: "See what is new" }).click();
    await view.button("Update my week").click();
    await view.closed();
    const { coreFixedEvents, drafts } = await lastSavedWeek(app);
    assert.deepEqual([...coreFixedEvents, ...drafts].map(({ title }) => title), ["Organic Lab", "Course survey", "Reading log"]);
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});

test("a look at Canvas that fails is made again on the next visit, and a link that leads nowhere is reported", async () => {
  const { app, calls, canvas, close, storage } = await openWithCanvas();
  try {
    const { page } = app;
    const view = canvasScreen(app);
    await view.open();
    await view.connect();
    await view.summary.getByText("This calendar has no events in your week").waitFor();

    // Only a student whose own current week is on screen has a use for a look.
    await app.setTime(WEDNESDAY_MORNING);
    await page.getByRole("button", { name: "Close calendar import" }).click();
    await page.getByRole("button", { name: "Course Planner" }).click();
    await view.visit();
    assert.equal(calls.length, 1);
    canvas.answer = () => new Response(null, { status: 503 });
    await page.getByRole("button", { name: "Weekly Planner" }).click();
    await app.idle();
    assert.equal(calls.length, 2);
    assert.equal(await view.news.count() + await view.refusal.count(), 0);

    canvas.answer = () => new Response(null, { status: 404 });
    await view.visit();
    assert.equal(calls.length, 3);
    await view.refusal.getByRole("button", { name: "Connect it again" }).click();
    await view.problem.getByText("Your link no longer leads to a Canvas calendar. Disconnect it").waitFor();
    assert.equal(await view.refusal.count(), 0);
    await view.button("Disconnect").click();
    canvas.holds(LAB);
    await view.connect(FEED.replace(SECRET, "user_new"));
    await view.row("Organic Lab").waitFor();
    assert.equal(storage.links().length, 1);
    assert.deepEqual(app.errors, []);
  } finally {
    await close();
  }
});
