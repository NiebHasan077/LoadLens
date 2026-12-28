import assert from "node:assert/strict";
import test from "node:test";
import type { SourceReference } from "../lib/loadlens/types.ts";
import { openApp, speedUpIntervals, waitUntilLoaded } from "./helpers/browser-app.ts";
import {
  chemistry,
  GYM,
  HOLIDAY,
  icsFile,
  importScreen,
  LAB,
  LAB_REPORT,
  ORIENTATION,
  problemSet,
  SEMINAR,
  SPRING,
  SURVEY,
  TUESDAY_MORNING,
  UNDATED,
} from "./helpers/calendar-import.ts";
import {
  at,
  DECEMBER_WEEK,
  FRIDAY,
  MONDAY,
  saved as savedAs,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests bring a calendar file into the Weekly Planner of the built app
// in Chromium, so run `pnpm build` first. No AI is involved.

test("what the student ticks in a calendar file enters the week, and nothing else does or leaves the browser", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const { page } = app;
    const view = importScreen(app);
    await view.planner.getByRole("button", { name: "Import your calendar" }).click();
    await view.dialog.getByText("Google Calendar").waitFor();
    assert.equal(await view.add.count(), 0);
    // The server has no key to encrypt a link with, so it takes none.
    assert.equal(await view.dialog.getByLabel("Canvas calendar link").count(), 0);
    await view.file.setInputFiles(icsFile(
      chemistry("09"), LAB, SEMINAR, GYM, problemSet("20261223"), SURVEY, LAB_REPORT, HOLIDAY, UNDATED,
    ));
    await view.summary.getByText("Tick what should enter your week of December 21–27. 1 entry could not be read.").waitFor();
    assert.deepEqual(await view.offers("Events"), [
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
    // A file is offered whole each time, so nothing remembers what was left out of it.
    assert.equal(saved.calendarDecisions, undefined);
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
    const view = importScreen(app);
    await view.open();
    await view.file.setInputFiles(icsFile(LAB, problemSet("20261225"), SURVEY));
    await view.add.click();
    await view.dialog.waitFor({ state: "detached" });
    assert.equal((await lastSavedWeek(app)).drafts.length, 2);

    const draft = view.drafts.filter({ hasText: "Problem set 9" });
    await draft.getByText("The deadline comes from your calendar.").waitFor();
    await draft.getByText("Due Fri, Dec 25 · 11:59 PM").waitFor();
    const confirm = draft.getByRole("button", { name: "Confirm estimate and replan" });
    await confirm.click();
    // LoadLens does not guess how long the student's own work takes.
    await draft.getByRole("alert").getByText("Enter 0.25 to 24 hours").waitFor();
    await draft.getByLabel("Estimated hours").fill("1.5");
    await confirm.click();
    await view.planner.getByRole("button", { name: /^Problem set 9 .* task$/ }).waitFor();

    await view.planner.getByRole("button", { name: "Remove, I will not plan this: Course survey" }).click();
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
    const view = importScreen(app);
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
    await openSavedWeek(app, { ...first, planSource: "claude" });
    await view.planner.getByText("This is the AI plan.").waitFor();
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

test("what the calendar has no longer leaves the week as the student ticks it, and one press brings it back", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const { page } = app;
    const view = importScreen(app);
    await view.bringIn(chemistry("09"), LAB, problemSet("20261225"), SURVEY);
    await page.getByRole("button", { name: "Next week" }).click();
    await view.bringIn(["UID:tour@school", "DTSTART:20261229T190000Z", "DTEND:20261229T200000Z", "SUMMARY:Museum tour"]);
    await page.getByRole("button", { name: "This week" }).click();
    const before = await lastSavedWeek(app);
    const titlesOf = (events: Array<{ title: string }> = []) => events.map(({ title }) => title);
    assert.deepEqual(titlesOf(before.nextWeek?.coreFixedEvents), ["CHEM 101", "CHEM 101", "CHEM 101", "Organic Lab", "Museum tour"]);

    // There is no class on Wednesday, the lab is over, and the teacher has taken the problem set back.
    await view.open();
    const wednesdayOff = [...chemistry("09"), "EXDATE;TZID=America/Chicago:20261223T090000"];
    await view.file.setInputFiles(icsFile(ORIENTATION, wednesdayOff, SURVEY, SPRING));
    await view.summary.getByText(
      "Tick what should change in your week of December 21–27. 3 entries of it are in your planner already.",
    ).waitFor();
    assert.deepEqual(await view.offers("No longer in your calendar"), [
      [true, "CHEM 101 | Wed 9:00 AM–9:50 AM | It leaves this week only, and the week after has it again"],
      [true, "Organic Lab | Thu 1:00 PM–3:50 PM"],
      [true, "Problem set 9 [CHEM 101] | Due Fri, Dec 25, 11:59 PM"],
    ]);
    const lecture = view.row("CHEM 101 Wed 9:00 AM");
    for (const row of [lecture, view.row("Organic Lab"), view.row("Problem set 9")]) await row.uncheck();
    await view.add.click();
    await view.problem.getByText("Tick what should change in your week.").waitFor();
    // The student does the problem set all the same.
    await lecture.check();
    await view.row("Organic Lab").check();
    await view.dialog.getByRole("button", { name: "Update my week" }).click();
    await view.dialog.waitFor({ state: "detached" });
    await view.told("LoadLens removed 2 events. It took Organic Lab out of next week too and planned that week again.").waitFor();
    await view.planner.getByRole("region", { name: "Canceled this week" }).getByText("CHEM 101, Wednesday, 9:00 AM to 9:50 AM").waitFor();
    assert.deepEqual([await view.block("CHEM 101").count(), await view.block("Organic Lab").count()], [2, 0]);
    const after = await lastSavedWeek(app);
    assert.deepEqual([titlesOf(after.coreFixedEvents), titlesOf(after.cancelled)], [["CHEM 101", "CHEM 101"], ["CHEM 101"]]);
    assert.deepEqual(titlesOf(after.drafts), ["Problem set 9 [CHEM 101]", "Course survey"]);
    assert.deepEqual(titlesOf(after.nextWeek?.coreFixedEvents), ["CHEM 101", "CHEM 101", "CHEM 101", "Museum tour"]);

    await view.undo.click();
    await view.undo.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), before);

    // One class moves to January, and what takes the place of the problem set may be the same work.
    await view.open();
    const wednesdayLater = [
      "UID:chem@school",
      "RECURRENCE-ID;TZID=America/Chicago:20261223T090000",
      "DTSTART;TZID=America/Chicago:20270107T140000",
      "DURATION:PT50M",
      "SUMMARY:CHEM 101",
    ];
    const problemSetAgain = ["UID:event-assignment-12", "DTSTART;VALUE=DATE:20261225", "SUMMARY:Problem set 9 and 10 [CHEM 101]"];
    await view.file.setInputFiles(icsFile(chemistry("09"), wednesdayLater, LAB, problemSetAgain, SURVEY));
    assert.deepEqual(await view.offers("Moved in your calendar"), [[true,
      "CHEM 101 | Now Thu, Jan 7, 2027, 2:00 PM–2:50 PM, before Wed, Dec 23, 9:00 AM–9:50 AM | "
        + "Only this date moves. The week after has it at its usual time again",
    ]]);
    assert.deepEqual(await view.offers("No longer in your calendar"), [
      [false, "Problem set 9 [CHEM 101] | Due Fri, Dec 25, 11:59 PM | A new deadline in your calendar may be the same work"],
    ]);
    await view.dialog.getByRole("button", { name: "Update my week" }).click();
    await view.dialog.waitFor({ state: "detached" });
    // A planned next week is told nothing of a date that is in neither.
    await view.told("LoadLens added 1 deadline, and moved 1 event.").waitFor();
    const later = await lastSavedWeek(app);
    assert.deepEqual([titlesOf(later.cancelled), later.nextWeek], [["CHEM 101"], before.nextWeek]);
    assert.equal(later.coreFixedEvents.find(({ title, startAt }) => title === "CHEM 101" && startAt.startsWith("2027-01-07"))?.category, "class");

    // A deadline waits outside the plan, so without it the plan stays as it is.
    await openSavedWeek(app, { ...before, planSource: "claude" });
    await view.bringIn(chemistry("09"), LAB, SURVEY);
    await view.told("LoadLens removed 1 deadline.").waitFor();
    const lessWork = await lastSavedWeek(app);
    assert.deepEqual([titlesOf(lessWork.drafts), lessWork.planSource], [["Course survey"], "claude"]);
    await view.undo.click();
    await view.undo.waitFor({ state: "detached" });
    assert.deepEqual((await lastSavedWeek(app)).drafts, before.drafts);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("what may be of another calendar, and a class that is over, start without a tick and say why", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = importScreen(app);
    await view.bringIn(problemSet("20261225"), SURVEY);
    await view.open();
    const mondays = ["UID:monday@school", "DTSTART:20261221T150000Z", "DURATION:PT50M", "SUMMARY:HIST 20 lecture"];
    await view.file.setInputFiles(icsFile(mondays, SURVEY, SPRING));
    assert.deepEqual(await view.offers("No longer in your calendar"), [
      [false, "Problem set 9 [CHEM 101] | Due Fri, Dec 25, 11:59 PM | This may be another calendar with the same name"],
    ]);
    assert.deepEqual(await view.offers("Events"), [
      [false, "HIST 20 lecture | Mon 9:00 AM–9:50 AM | This is over, and your calendar has no other date for it"],
    ]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the work that was done of a deadline is done again once its removal is taken back", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = importScreen(app);
    const readingLog = ["UID:event-assignment-13", "DTSTART:20261227T180000Z", "SUMMARY:Reading log"];
    await view.bringIn(problemSet("20261224"), SURVEY, readingLog);
    const first = await lastSavedWeek(app);
    const [{ deadlineAt, id, source, title }, ...others] = first.drafts;
    // Since Monday it has an estimate, and its first two hours are over by now.
    const { plan, tasks } = savedAs(week([task(id, 240, { deadlineAt, source, title })]));
    assert.deepEqual(plan.blocks.map(({ startAt }) => startAt.slice(0, 10)), [MONDAY, TUESDAY]);
    await openSavedWeek(app, { ...first, drafts: others, plan, tasks });
    const before = await lastSavedWeek(app);

    await view.bringIn(ORIENTATION, SURVEY, readingLog);
    await view.told("LoadLens removed 1 deadline.").waitFor();
    const without = await lastSavedWeek(app);
    assert.deepEqual([without.tasks, without.plan.blocks], [[], []]);
    await view.undo.click();
    await view.undo.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), before);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("one press takes an import back, and nothing else", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const { page } = app;
    const view = importScreen(app);
    await view.bringIn(chemistry("09"), problemSet("20261223"));
    await view.told("LoadLens added 3 events and 1 deadline.").waitFor();
    assert.ok(await view.start.evaluate((button) => button === document.activeElement), "the focus is not back where it was");
    const first = await lastSavedWeek(app);
    // By now there is an essay, which the AI plans a day later than the local scheduler.
    const planFrom = (date: string) => savedAs(
      week([task("Essay", 60, { earliestStartAt: at(date, "08:00") })], first.coreFixedEvents),
    );
    const { plan: localPlan, tasks } = planFrom(WEDNESDAY);
    const planned = { ...first, tasks, plan: planFrom(THURSDAY).plan, localPlan, planSource: "claude" as const };
    await openSavedWeek(app, planned);

    // Deadlines wait outside the plan, so a plan that the student chooses in the meantime stays.
    await view.bringIn(chemistry("09"), problemSet("20261225"), SURVEY);
    await view.told("LoadLens added 1 deadline, and moved 1 deadline.").waitFor();
    assert.deepEqual((await lastSavedWeek(app)).drafts.map(({ title }) => title), ["Problem set 9 [CHEM 101]", "Course survey"]);
    await view.planner.getByRole("button", { name: "Use the local plan" }).first().click();
    await view.undo.click();
    await view.undo.waitFor({ state: "detached" });
    assert.deepEqual(await lastSavedWeek(app), { ...first, tasks, plan: localPlan });

    // A class that moves ends the AI plan, and Undo brings both back.
    await openSavedWeek(app, planned);
    await view.bringIn(chemistry("10"), problemSet("20261223"), SURVEY);
    await view.told("LoadLens added 1 deadline, and moved 3 events.").waitFor();
    assert.equal((await lastSavedWeek(app)).planSource, "deterministic");
    await view.undo.click();
    await view.planner.getByText("This is the AI plan.").waitFor();
    assert.deepEqual(await lastSavedWeek(app), planned);

    // Next week is as unplanned as before, so it keeps following this one.
    await page.getByRole("button", { name: "Next week" }).click();
    await view.bringIn(["UID:tour@school", "DTSTART:20261229T190000Z", "DTEND:20261229T200000Z", "SUMMARY:Museum tour"]);
    await view.told("LoadLens added 1 event.").waitFor();
    assert.equal((await lastSavedWeek(app)).nextWeek?.coreFixedEvents.at(-1)?.title, "Museum tour");
    await view.undo.click();
    assert.deepEqual(await lastSavedWeek(app), planned);
    await page.getByRole("button", { name: "This week" }).click();

    // What the student does next ends it, or Undo would bring back what they have removed.
    await view.bringIn(chemistry("09"), problemSet("20261223"), SURVEY);
    await view.told("LoadLens added 1 deadline.").waitFor();
    await view.planner.getByRole("button", { name: "Remove, I will not plan this: Problem set 9 [CHEM 101]" }).click();
    await view.undo.waitFor({ state: "detached" });
    assert.deepEqual((await lastSavedWeek(app)).drafts.map(({ title }) => title), ["Course survey"]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("a file that is no calendar, is too large or has nothing for the week is refused in words", async () => {
  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = importScreen(app);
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
    const view = importScreen(demo);
    await view.open();
    await view.dialog.getByText("Reset weekly data starts your own week").waitFor();
    assert.equal(await view.file.count(), 0);
    assert.deepEqual(demo.errors, []);
  } finally {
    await demo.close();
  }

  const app = await openApp(TUESDAY_MORNING);
  try {
    const view = importScreen(app);
    // The page was open before the week ended, or it would show the new week.
    await speedUpIntervals(app);
    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, { tasks: [] }), "2026-12-27T20:40:00-06:00");
    await app.setTime("2026-12-27T21:05:00-06:00");
    await view.planner.getByRole("button", { name: "Start the new week" }).waitFor();
    await view.open();
    await view.dialog.getByText("This week is over. Start the new week first").waitFor();
    assert.equal(await view.file.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
