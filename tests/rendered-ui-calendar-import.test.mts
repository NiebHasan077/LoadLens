import assert from "node:assert/strict";
import test from "node:test";
import type { SourceReference } from "../lib/loadlens/types.ts";
import { openApp, speedUpIntervals, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import { at, DECEMBER_WEEK, FRIDAY, WEDNESDAY } from "./helpers/december-week.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests bring a calendar file into the Weekly Planner of the built app
// in Chromium, so run `pnpm build` first. No AI is involved.

// Tuesday, December 22, 2026, 9:07 AM in Chicago.
const TUESDAY_MORNING = { now: "2026-12-22T15:07:00Z", start: "new" } as const;

/** One weekly class on Mondays, Wednesdays and Fridays, from this hour to the next. */
const chemistry = (hour: string) => [
  "UID:chem@school",
  `DTSTART;TZID=America/Chicago:20260824T${hour}0000`,
  "DURATION:PT50M",
  "RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR",
  "SUMMARY:CHEM 101",
];
const LAB = ["UID:lab@school", "DTSTART:20261224T190000Z", "DTEND:20261224T215000Z", "SUMMARY:Organic Lab"];
const SEMINAR = ["UID:seminar@school", "DTSTART:20261224T200000Z", "DTEND:20261224T210000Z", "SUMMARY:Law seminar"];
const GYM = ["UID:gym@home", "DTSTART:20261223T000000Z", "DTEND:20261223T010000Z", "TRANSP:TRANSPARENT", "SUMMARY:Gym with Jordan"];
const problemSet = (date: string) =>
  ["UID:event-assignment-9", `DTSTART;VALUE=DATE:${date}`, "SUMMARY:Problem set 9 [CHEM 101]"];
const SURVEY = ["UID:event-assignment-10", "DTSTART:20261226T180000Z", "SUMMARY:Course survey"];
const LAB_REPORT = ["UID:event-assignment-11", "DTSTART;VALUE=DATE:20261230", "SUMMARY:Lab report"];
const HOLIDAY = ["UID:holiday@home", "DTSTART;VALUE=DATE:20261225", "SUMMARY:Christmas Day"];
const UNDATED = ["UID:undated@home", "SUMMARY:No date"];

function icsFile(...events: string[][]) {
  const lines = events.flatMap((event) => ["BEGIN:VEVENT", ...event, "END:VEVENT"]);
  const text = ["BEGIN:VCALENDAR", "VERSION:2.0", ...lines, "END:VCALENDAR", ""].join("\r\n");
  return { name: "school.ics", mimeType: "text/calendar", buffer: Buffer.from(text) };
}

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  const dialog = page.getByRole("dialog", { name: "Import a calendar" });
  const rows = (section: string) => dialog.locator("section.import-section", { has: page.getByRole("heading", { name: section, exact: true }) })
    .getByRole("listitem");
  return {
    planner,
    dialog,
    file: dialog.getByLabel("Calendar file (.ics)"),
    summary: dialog.getByRole("status"),
    problem: dialog.getByRole("alert"),
    add: dialog.getByRole("button", { name: "Add to my week" }),
    row: (title: string) => dialog.getByRole("checkbox", { name: title }),
    fields: (title: string) => dialog.getByRole("group", { name: `Kind and place of ${title}` }),
    block: (title: string) => planner.locator(".calendar-block", { hasText: title }),
    drafts: planner.locator(".estimate-card"),
    /** The rows of a section, each with its tick. */
    offers: async (section: string) => Promise.all((await rows(section).all()).map(async (row) => [
      await row.getByRole("checkbox").isChecked(),
      // The title, the times and a note, without the names of the fields beside them.
      (await row.locator(".import-choice > span > *").allInnerTexts()).join(" | "),
    ])),
    async open() {
      await planner.getByRole("button", { name: "Import calendar", exact: true }).click();
      await dialog.waitFor();
    },
  };
}

test("what the student ticks in a calendar file enters the week, and nothing else does or leaves the browser", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const { page } = app;
    const view = screen(app);
    await view.planner.getByRole("button", { name: "Import your calendar" }).click();
    await view.dialog.getByText("Google Calendar").waitFor();
    assert.equal(await view.add.count(), 0);
    await view.file.setInputFiles(icsFile(
      chemistry("09"), LAB, SEMINAR, GYM, problemSet("20261223"), SURVEY, LAB_REPORT, HOLIDAY, UNDATED,
    ));
    await view.summary.getByText("Tick what should enter your week of December 21–27. 1 entry could not be read.").waitFor();
    assert.deepEqual(await view.offers("Events this week"), [
      [true, "CHEM 101 | Mon, Wed, Fri 9:00 AM–9:50 AM"],
      [false, "Gym with Jordan | Tue 6:00 PM–7:00 PM | Your calendar shows this time as free"],
      [true, "Organic Lab | Thu 1:00 PM–3:50 PM"],
      [false, "Law seminar | Thu 2:00 PM–3:00 PM | Overlaps Organic Lab"],
    ]);
    assert.deepEqual(await view.offers("Deadlines"), [
      [true, "Problem set 9 [CHEM 101] | Due Wed, Dec 23, 11:59 PM"],
      [true, "Course survey | Due Sat, Dec 26, 12:00 PM"],
      [false, "Lab report | Due Wed, Dec 30, 11:59 PM"],
    ]);
    assert.deepEqual(await view.offers("All-day entries"), [[false, "Christmas Day | Fri, Dec 25"]]);

    // The lab meets online, and the seminar is a study group that the student leads.
    assert.equal(await view.fields("Organic Lab").getByLabel("Location").inputValue(), "campus");
    await view.fields("Organic Lab").getByLabel("Location").selectOption("online");
    assert.equal(await view.fields("Law seminar").count(), 0);
    await view.row("Law seminar").check();
    await view.fields("Law seminar").getByLabel("Event type").selectOption("work");
    assert.equal(await view.fields("Law seminar").getByLabel("Location").inputValue(), "off-campus");
    await view.row("Course survey").uncheck();
    await view.row("Lab report").check();
    assert.equal(await view.block("CHEM 101").count(), 0, "nothing enters the week before the student adds it");
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });

    const columns = view.planner.locator(".day-track");
    for (const [day, [classes, commutes]] of [[1, 2], [0, 0], [1, 2], [0, 0], [1, 2]].entries()) {
      const count = (title: string) => columns.nth(day).locator(".calendar-block", { hasText: title }).count();
      assert.equal(await count("CHEM 101"), classes, `day ${day}`);
      assert.equal(await count("Commute"), commutes, `day ${day}`);
    }
    await view.planner.getByText("Organic Lab and Law seminar overlap").waitFor();
    assert.deepEqual(await view.drafts.getByRole("heading").allInnerTexts(), ["Problem set 9 [CHEM 101]", "Lab report"]);

    const saved = await lastSavedWeek(app);
    const seen = ({ kind, externalId }: SourceReference) => [kind, externalId];
    assert.deepEqual(saved.coreFixedEvents.map(({ category, location, source, title }) => [title, category, location, ...seen(source)]), [
      ["CHEM 101", "class", "campus", "calendar", "chem@school/2026-12-21"],
      ["CHEM 101", "class", "campus", "calendar", "chem@school/2026-12-23"],
      ["CHEM 101", "class", "campus", "calendar", "chem@school/2026-12-25"],
      ["Organic Lab", "class", "online", "calendar", "lab@school"],
      ["Law seminar", "work", "off-campus", "calendar", "seminar@school"],
    ]);
    assert.deepEqual(saved.drafts.map(({ deadlineAt, title }) => [title, deadlineAt]), [
      ["Problem set 9 [CHEM 101]", at(WEDNESDAY, "23:59")],
      ["Lab report", at("2026-12-30", "23:59")],
    ]);
    const sent = JSON.stringify(app.requests);
    for (const leftOut of ["Gym with Jordan", "Course survey", "Christmas Day"]) assert.ok(!sent.includes(leftOut), leftOut);

    // It is all there after a reload, and a week has one source more.
    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await view.block("CHEM 101").count(), 3);
    assert.equal(await view.drafts.count(), 2);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("an imported deadline is planned once it has an estimate, and what is imported can be removed", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const { page } = app;
    const view = screen(app);
    await view.open();
    await view.file.setInputFiles(icsFile(LAB, problemSet("20261225"), SURVEY));
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    assert.equal((await lastSavedWeek(app)).drafts.length, 2);

    const draft = view.drafts.filter({ hasText: "Problem set 9" });
    await draft.getByText("Your calendar supplied the deadline.").waitFor();
    await draft.getByText("Due Fri, Dec 25 · 11:59 PM").waitFor();
    const confirm = draft.getByRole("button", { name: "Confirm estimate and replan" });
    await confirm.click();
    // LoadLens does not guess how long the student's own work takes.
    await draft.getByRole("alert").getByText("Enter 0.25 to 24 hours").waitFor();
    await draft.getByLabel("Estimated hours").fill("1.5");
    await confirm.click();
    await view.planner.getByRole("button", { name: /^Problem set 9 .* task$/ }).waitFor();

    await view.planner.getByRole("button", { name: "Remove Course survey" }).click();
    await view.planner.getByText("All estimates confirmed").waitFor();
    for (const [title, kind] of [["Organic Lab", "event"], ["Problem set 9", "task"]]) {
      await view.block(title).first().click();
      const editor = page.getByRole("dialog");
      await editor.getByRole("button", { name: `Delete ${title}` }).getByText(`Delete ${kind}`).click();
      await view.block(title).first().waitFor({ state: "detached" });
    }
    const saved = await lastSavedWeek(app);
    assert.deepEqual([saved.coreFixedEvents, saved.drafts, saved.tasks], [[], [], []]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a second import offers what is new or has moved since, and leaves the plan alone when nothing in it changes", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = screen(app);
    await view.open();
    await view.file.setInputFiles(icsFile(chemistry("09"), problemSet("20261223")));
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    const first = await lastSavedWeek(app);

    await view.open();
    await view.file.setInputFiles(icsFile(chemistry("09"), problemSet("20261223")));
    await view.summary.getByText("Nothing new: your planner has all that this calendar holds for now.").waitFor();
    assert.equal(await view.add.count(), 0);

    // The teacher gives more time, and another deadline is new. The student has an AI plan by now.
    await view.dialog.getByRole("button", { name: "Cancel" }).click();
    const claudeExplanation = { headline: "Friday stays free", summary: "", whyThisPlan: [], tradeoffs: [], nextStep: "" };
    await openSavedWeek(app, { ...first, planSource: "claude", claudeExplanation });
    await view.planner.getByText("Friday stays free").waitFor();
    await view.open();
    await view.file.setInputFiles(icsFile(chemistry("09"), problemSet("20261225"), SURVEY));
    await view.summary.getByText("3 entries of it are in your planner already.").waitFor();
    assert.deepEqual(await view.offers("Moved in your calendar"), [
      [true, "Problem set 9 [CHEM 101] | Now Fri, Dec 25, 11:59 PM, before Wed, Dec 23, 11:59 PM"],
    ]);
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    const second = await lastSavedWeek(app);
    assert.deepEqual(second.drafts.map(({ deadlineAt, id }) => [id, deadlineAt]), [
      [first.drafts[0].id, at(FRIDAY, "23:59")],
      [second.drafts[1].id, at("2026-12-26", "12:00")],
    ]);
    assert.deepEqual([second.planSource, second.plan], ["claude", first.plan]);

    // Then the class moves, and its commutes move with it.
    await view.open();
    await view.file.setInputFiles(icsFile(chemistry("10"), problemSet("20261225"), SURVEY));
    await view.dialog.getByText("Now Wed, Dec 23, 10:00 AM–10:50 AM, before Wed, Dec 23, 9:00 AM–9:50 AM").waitFor();
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    const third = await lastSavedWeek(app);
    assert.equal(third.planSource, "deterministic");
    assert.deepEqual(third.coreFixedEvents.map(({ id }) => id), first.coreFixedEvents.map(({ id }) => id));
    assert.equal(third.coreFixedEvents[1].startAt, at(WEDNESDAY, "10:00"));
    const wednesday = view.planner.locator(".day-track").nth(2);
    await wednesday.locator(".calendar-block", { hasText: "Commute to campus · 9:30 AM" }).waitFor();
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a file that is no calendar, is too large or has nothing for the week is refused in words", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = screen(app);
    await view.open();
    const file = (name: string, buffer: Buffer) => ({ name, mimeType: "text/plain", buffer });
    await view.file.setInputFiles(file("notes.txt", Buffer.from("Chemistry on Monday")));
    await view.problem.getByText("This file is not a calendar. Choose one whose name ends in .ics.").waitFor();
    await view.file.setInputFiles(file("huge.ics", Buffer.alloc(15_000_001, "a")));
    await view.problem.getByText("This file is too large").waitFor();
    assert.equal(await view.add.count(), 0);

    await view.file.setInputFiles(icsFile(["UID:old@school", "DTSTART:20200106T150000Z", "DTEND:20200106T160000Z", "SUMMARY:Old class"]));
    await view.summary.getByText("This calendar has no events in your week of December 21–27 and nothing due by the end of the next one.").waitFor();
    assert.equal(await view.problem.count(), 0);
    assert.equal(await view.add.count(), 0);

    await view.file.setInputFiles(icsFile(SURVEY));
    await view.row("Course survey").uncheck();
    await view.add.click();
    await view.problem.getByText("Tick what should enter your week.").waitFor();
    await view.row("Course survey").check();
    assert.equal(await view.problem.count(), 0);
    await view.dialog.getByRole("button", { name: "Cancel" }).click();
    await view.dialog.waitFor({ state: "detached" });
    assert.equal(await view.drafts.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the demo week and a week that is over take no calendar, and say what to do instead", async () => {
  const demo = await openApp({ now: TUESDAY_MORNING.now });
  try {
    const view = screen(demo);
    await view.open();
    await view.dialog.getByText("Reset weekly data starts your own week").waitFor();
    assert.equal(await view.file.count(), 0);
  } finally {
    await demo.close();
  }

  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = screen(app);
    // The page was open before the week ended, or it would show the new week.
    await speedUpIntervals(app);
    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, { tasks: [] }), "2026-12-27T20:40:00-06:00");
    await app.setTime("2026-12-27T21:05:00-06:00");
    await view.planner.getByRole("button", { name: "Start the new week" }).waitFor();
    await view.open();
    await view.dialog.getByText("This week is over. Start the new week first").waitFor();
    assert.equal(await view.file.count(), 0);
  } finally {
    await app.close();
  }
});
