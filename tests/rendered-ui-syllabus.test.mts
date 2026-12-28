import assert from "node:assert/strict";
import test from "node:test";
import { openApp, type OpenApp } from "./helpers/browser-app.ts";
import { icsFile, importScreen, TUESDAY_MORNING } from "./helpers/calendar-import.ts";
import { claudeError, claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";

// These tests read a syllabus in the built app in Chromium, so run `pnpm build`
// first. The browser takes the text out of a file, and the model that finds the
// deadlines in it is a stub.

const CLAUDE = { ANTHROPIC_API_KEY: "sk-ant-test" };

const SYLLABUS = `
  <h1>CHEM 101: General Chemistry</h1>
  <p>Homework counts 40%, labs 20%, and the exam 40%.</p>
  <table>
    <tr><th>Class</th><th>Date</th><th>Topic</th><th>Due</th></tr>
    <tr><td>1</td><td>Dec 21</td><td>Atoms</td><td>Problem set 1</td></tr>
    <tr><td>2</td><td>Dec 23</td><td>Gases</td><td>Problem set 2 (5:00 PM)</td></tr>
    <tr><td>3</td><td>Dec 30</td><td>Liquids</td><td>Lab report 1</td></tr>
  </table>
  <h1 style="break-before: page">Later in the term</h1>
  <p>Read chapter 9 by the Friday of week 5.</p>
  <p>Final exam: February 10, 2:00 PM</p>`;

type More = { kind?: string; time?: string; zone?: { name: string; words: string } };

function entry(title: string, date: string, quote: string, more: More = {}) {
  return { title, date, quote, kind: "work", time: null, zone: null, ...more };
}

const FOUND = {
  course: "CHEM 101",
  deadlines: [
    entry("Problem set 1", "2026-12-21", "1 Dec 21 Atoms Problem set 1"),
    entry("Problem set 2", "2026-12-23", "2 Dec 23 Gases Problem set 2 (5:00 PM)", { time: "17:00" }),
    entry("Lab report 1", "2026-12-30", "3 Dec 30 Liquids Lab report 1"),
    entry("Chapter 9", "2027-01-22", "Read chapter 9 by the Friday of week 5."),
    entry("Final exam", "2027-02-10", "Final exam: February 10, 2:00 PM", { kind: "exam", time: "14:00" }),
    entry("Term paper", "2027-02-01", "The term paper is due February 1."),
    entry("Participation", "every week", "Homework counts 40%"),
  ],
};

/** A PDF as a word processor would write it, made by the browser itself. */
async function pdfOf({ page }: OpenApp, html: string) {
  const other = await page.context().newPage();
  await other.setContent(html);
  const buffer = await other.pdf({ format: "Letter" });
  await other.close();
  return { name: "syllabus.pdf", mimeType: "application/pdf", buffer };
}

/** The Weekly Planner, and the dialog that reads a syllabus. */
function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const dialog = page.getByRole("dialog", { name: "Read a syllabus" });
  const notice = page.getByRole("dialog", { name: "What LoadLens sends to an AI model" });
  const waiting = planner.locator(".estimate-review-card");
  return {
    planner,
    dialog,
    notice,
    file: dialog.getByLabel("Syllabus as a PDF or text file"),
    text: dialog.getByLabel("Text of the syllabus"),
    find: dialog.getByRole("button", { name: "Find deadlines" }),
    problem: dialog.getByRole("alert"),
    summary: dialog.locator(".import-summary"),
    row: (title: string) => dialog.getByRole("checkbox", { name: title }),
    add: dialog.getByRole("button", { name: "Add to my planner" }),
    waiting,
    /** The deadlines that wait for an estimate, those far ahead included. */
    drafts: async () => (await waiting.locator(".estimate-card h3").allTextContents()),
    /** Each deadline that was found, with its tick, its time, its quote and a note. */
    offers: async () => Promise.all((await dialog.getByRole("listitem").all()).map(async (row) => [
      await row.getByRole("checkbox").isChecked(),
      ...await row.locator("strong, .import-choice > span > span, .import-note").allInnerTexts(),
    ])),
    async open() {
      await planner.getByRole("button", { name: "Read a syllabus" }).click();
      await dialog.waitFor();
    },
  };
}

const aiRequests = (app: OpenApp) => app.requests.filter(({ path }) => path === "/api/claude/syllabus");

test("the deadlines in a PDF wait for an estimate once the student has ticked them", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const fetchStub = stubFetch(() => claudeReply(FOUND));
  const app = await openApp({ ...TUESDAY_MORNING, agreedToAi: false });
  try {
    const { page } = app;
    const view = screen(app);
    await view.open();
    await view.file.setInputFiles(await pdfOf(app, SYLLABUS));
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>("dialog textarea")?.value.includes("Final exam"));
    const text = await view.text.inputValue();
    assert.match(text, /^CHEM 101: General Chemistry\n/);
    assert.match(text, /2\s+Dec 23\s+Gases\s+Problem set 2 \(5:00 PM\)/);
    // What the student takes out of the text does not go to the model.
    await view.text.fill(text.replace("Homework counts 40%, labs 20%, and the exam 40%.", ""));

    await view.find.click();
    await view.notice.getByRole("button", { name: "Not now" }).click();
    assert.deepEqual([aiRequests(app).length, await view.dialog.count()], [0, 1]);
    await view.find.click();
    await view.notice.getByRole("button", { name: "Turn on AI" }).click();
    await view.add.waitFor();
    const sent = JSON.stringify(fetchStub.calls[0].body);
    assert.deepEqual([sent.includes("Final exam: February 10"), sent.includes("Homework counts")], [true, false]);
    assert.equal(
      await view.summary.innerText(),
      "Tick what should enter your planner. 1 deadline is over. 1 entry had no date that LoadLens can use.",
    );
    assert.equal(await view.summary.evaluate((element) => element === document.activeElement), true);
    assert.deepEqual(await view.offers(), [
      [true, "Problem set 2 [CHEM 101]", "Due Wed, Dec 23, 5:00 PM\n2 Dec 23 Gases Problem set 2 (5:00 PM)"],
      [true, "Lab report 1 [CHEM 101]", "Due Wed, Dec 30, 11:59 PM\n3 Dec 30 Liquids Lab report 1"],
      [false, "Chapter 9 [CHEM 101]", "Due Fri, Jan 22, 2027, 11:59 PM\nRead chapter 9 by the Friday of week 5.",
        "LoadLens cannot confirm from these words when this is due, so check it before you tick it."],
      [false, "Term paper [CHEM 101]", "Due Mon, Feb 1, 2027, 11:59 PM",
        "LoadLens could not find this in your text, so check it before you tick it."],
      [true, "Study for Final exam [CHEM 101]", "Due Wed, Feb 10, 2027, 2:00 PM\nFinal exam: February 10, 2:00 PM"],
    ]);

    await view.row("Chapter 9").check();
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    assert.deepEqual(await view.drafts(), [
      "Problem set 2 [CHEM 101]", "Lab report 1 [CHEM 101]", "Chapter 9 [CHEM 101]", "Study for Final exam [CHEM 101]",
    ]);
    assert.equal(await view.waiting.locator(".count-badge").innerText(), "2");
    const later = view.waiting.getByText("2 more due after Sun, Jan 3, 2027");
    const exam = view.waiting.locator(".estimate-card", { hasText: "Study for Final exam" });
    assert.equal(await exam.isVisible(), false);
    await later.click();
    await exam.getByText("The deadline comes from your syllabus.").waitFor();

    // Read again, the syllabus offers only what the student left out.
    await view.open();
    await view.text.fill(text);
    await view.find.click();
    await view.add.waitFor();
    assert.deepEqual((await view.offers()).map(([, title]) => title), ["Term paper [CHEM 101]"]);
    assert.match(await view.summary.innerText(), /4 deadlines are in your planner already\./);
    await app.page.keyboard.press("Escape");

    // A calendar that has the same work under another name says so.
    const calendar = importScreen(app);
    await calendar.open();
    await calendar.file.setInputFiles(icsFile(
      ["UID:event-assignment-2", "DTSTART;VALUE=DATE:20261223", "SUMMARY:Pset 2: Gases [CHEM-101-002]"],
    ));
    await calendar.row("Pset 2: Gases").waitFor();
    assert.deepEqual(await calendar.offers("Deadlines"), [[
      true,
      "Pset 2: Gases [CHEM-101-002] | Due Wed, Dec 23, 11:59 PM | May be the same as Problem set 2 [CHEM 101], which is due that day too",
    ]]);
    assert.deepEqual(app.errors, []);
  } finally {
    fetchStub.restore();
    await app.close();
    restoreEnvironment();
  }
});

test("a syllabus without years and with the times of another zone shows what LoadLens made of it", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const zone = { name: "America/New_York", words: "ET" };
  const fetchStub = stubFetch(() => claudeReply({
    course: "HIST 202",
    deadlines: [
      // It was due four weeks ago, and not in another year.
      entry("Essay plan", "2027-09-14", "1 Sep 14 Essay plan", { time: "23:59", zone }),
      entry("Essay 1", "2026-10-19", "2 Oct 19 Essay 1", { time: "23:59", zone }),
      entry("Essay 1", "2026-10-19", "Essay 1, October 19"),
      entry("Essay 2", "2027-01-11", "3 Jan 11 Essay 2", { time: "23:59", zone }),
      entry("Midterm", "2026-10-14", "Midterm: October 14", { kind: "exam" }),
    ],
  }));
  const app = await openApp({ now: "2026-10-10T12:00:00-05:00", start: "new" });
  try {
    const calendar = importScreen(app);
    await calendar.open();
    await calendar.file.setInputFiles(icsFile(
      ["UID:event-assignment-1", "DTSTART:20261014T150000Z", "SUMMARY:Midterm [HIST 202]"],
    ));
    await calendar.row("Midterm").check();
    await calendar.add.click();
    await calendar.dialog.waitFor({ state: "detached" });

    const view = screen(app);
    await view.open();
    await view.text.fill("HIST 202\nAll work is due at 11:59 PM ET.\n1 Sep 14 Essay plan\n2 Oct 19 Essay 1\n3 Jan 11 Essay 2\nMidterm: October 14");
    await view.find.click();
    await view.add.waitFor();
    assert.deepEqual(await view.offers(), [
      [false, "Study for Midterm [HIST 202]", "Due Tue, Oct 13, 11:59 PM\nMidterm: October 14",
        "Your planner already has Midterm [HIST 202]. Tick this one only if it is something else."],
      [true, "Essay 1 [HIST 202]", "Due Mon, Oct 19, 10:59 PM\n2 Oct 19 Essay 1",
        "LoadLens turned Mon, Oct 19, 11:59 PM EDT into your time."],
      [true, "Essay 2 [HIST 202]", "Due Mon, Jan 11, 2027, 10:59 PM\n3 Jan 11 Essay 2",
        "LoadLens turned Mon, Jan 11, 2027, 11:59 PM EST into your time."],
      [false, "Essay plan [HIST 202]", "Due Tue, Sep 14, 2027, 10:59 PM\n1 Sep 14 Essay plan",
        "LoadLens turned Tue, Sep 14, 2027, 11:59 PM EDT into your time. LoadLens cannot confirm from these words when this is due, so check it before you tick it."],
    ]);

    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    assert.deepEqual(await view.drafts(), ["Midterm [HIST 202]", "Essay 1 [HIST 202]", "Essay 2 [HIST 202]"]);
    await view.waiting.getByText("2 more due after Sun, Oct 18").click();
    await view.waiting.getByText("Due Mon, Jan 11, 2027 · 10:59 PM").waitFor();

    // The wrong syllabus is gone with one press, and what came from the calendar stays.
    await calendar.told("LoadLens added 2 deadlines.").waitFor();
    await calendar.undo.click();
    await calendar.undo.waitFor({ state: "detached" });
    assert.deepEqual(await view.drafts(), ["Midterm [HIST 202]"]);
    assert.deepEqual(app.errors, []);
  } finally {
    fetchStub.restore();
    await app.close();
    restoreEnvironment();
  }
});

test("a syllabus that cannot be read says why, and the student goes on with the same text", async () => {
  const restoreEnvironment = withEnvironment(CLAUDE);
  const answers = [
    () => claudeError(400, "invalid_request_error", "no"),
    () => claudeReply({ course: null, deadlines: [] }),
  ];
  const fetchStub = stubFetch((_call, index) => answers[index]());
  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = screen(app);
    await view.open();
    await view.find.click();
    assert.equal(await view.problem.innerText(), "Choose a file, or paste the text of a syllabus.");

    const file = (name: string, content: string | Buffer) =>
      ({ name, mimeType: "application/octet-stream", buffer: Buffer.from(content) });
    const refused: Array<[Parameters<typeof view.file.setInputFiles>[0], RegExp]> = [
      [file("syllabus.docx", "PK\u0003\u0004\0\0"), /^Choose a PDF or a text file/],
      [file("syllabus.pdf", "This is no PDF"), /^LoadLens could not read this file/],
      [await pdfOf(app, "<svg width=200 height=200><circle r=80 cx=90 cy=90 /></svg>"), /^LoadLens found no text in this file/],
      [file("book.txt", "Read. ".repeat(100_000)), /^This text has 500,000 characters, and the AI reads at most 50,000 at once/],
    ];
    for (const [chosen, reason] of refused) {
      await view.file.setInputFiles(chosen);
      await view.problem.filter({ hasText: reason }).waitFor();
    }
    await view.find.click();
    assert.match(await view.problem.innerText(), /^This text has 500,000 characters/);
    assert.equal(aiRequests(app).length, 0);

    await view.file.setInputFiles(file("syllabus.txt", "Problem set 2 is due on Wednesday."));
    await view.problem.waitFor({ state: "detached" });
    await view.find.click();
    await view.problem.filter({ hasText: "You can still add the deadlines yourself." }).waitFor();
    await view.find.click();
    await view.dialog.getByText("The AI found no deadline in this text that is still ahead.").waitFor();
    await view.dialog.getByRole("button", { name: "Change the text" }).click();
    assert.equal(await view.text.inputValue(), "Problem set 2 is due on Wednesday.");
    assert.equal(await view.text.evaluate((element) => element === document.activeElement), true);
    assert.equal(fetchStub.calls.length, 2);
    assert.deepEqual(app.errors, []);
  } finally {
    fetchStub.restore();
    await app.close();
    restoreEnvironment();
  }
});

test("a syllabus needs an AI model and a week that can still change", async () => {
  for (const [settings, canRead] of [[{}, false], [CLAUDE, true]] as const) {
    const restoreEnvironment = withEnvironment(settings);
    const app = await openApp();
    try {
      const view = screen(app);
      await view.planner.getByRole("button", { name: "Import calendar", exact: true }).waitFor();
      assert.equal(await view.planner.getByRole("button", { name: "Read a syllabus" }).count(), canRead ? 1 : 0);
      if (canRead) {
        await view.open();
        await view.dialog.getByText("This is the demo week, and its dates are set.").waitFor();
        assert.equal(await view.text.count(), 0);
      }
      assert.deepEqual(app.errors, []);
    } finally {
      await app.close();
      restoreEnvironment();
    }
  }
});
