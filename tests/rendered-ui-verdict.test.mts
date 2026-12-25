import assert from "node:assert/strict";
import test from "node:test";
import type { FlexibleTask } from "../lib/loadlens/types.ts";
import { type OpenApp, openApp } from "./helpers/browser-app.ts";
import { at, MONDAY, saved, task, TUESDAY, week } from "./helpers/december-week.ts";
import { openSavedWeek } from "./helpers/saved-week.ts";

// These tests read in the built app what the planner says of a week: whether it
// fits, why not, and what is only a note. Run `pnpm build` first. The week is
// December 21 to 27, 2026, in Chicago, and has not begun.

const NOW = at(MONDAY, "07:00");
const FITS = "All must-do and should-do work fits while preserving your protected capacity.";

function screen({ page }: OpenApp) {
  const planner = page.getByTestId("weekly-planner");
  return {
    rhythm: planner.getByLabel("Preferred work rhythm"),
    /** What the Plan Review says of the fit. */
    review: () => page.getByTestId("plan-review-card").locator("p").first().innerText(),
    /** The verdict, its sentence, and the note where there is one. */
    async verdict() {
      const [label, text] = await planner.locator(".status-panel").locator("strong, p").allInnerTexts();
      return [label, ...text.split("\n")];
    },
  };
}

test("a week at risk names what may not fit: the reserve, should-do work, or both", async () => {
  // Monday has room for 10 hours and 15 minutes without its reserve.
  const thesis = task("thesis", 660, { deadlineAt: at(MONDAY, "22:00") });
  const quiz = task("quiz", 120, {
    earliestStartAt: at(TUESDAY, "09:00"), deadlineAt: at(TUESDAY, "10:00"), priority: "should",
  });
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    const reserve = "it uses 45m of your protected reserve";
    const left = "1h of should-do work cannot fit before its deadline";
    for (const [tasks, reasons] of [
      [[thesis], reserve],
      [[quiz], left],
      [[thesis, quiz], `${reserve}, and ${left}`],
    ] as Array<[FlexibleTask[], string]>) {
      await openSavedWeek(app, saved(week(tasks)));
      const [label, sentence] = await view.verdict();
      assert.deepEqual([label, sentence], ["At risk", `Required work fits, but ${reasons}.`]);
      assert.equal(await view.review(), sentence);
    }
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("work at less liked hours is a note beside the verdict, and the chosen rhythm says which hours those are", async () => {
  const lab = (date: string) =>
    task(`lab-${date}`, 60, { earliestStartAt: at(date, "08:00"), deadlineAt: at(date, "09:00") });
  const essay = task("essay", 120, { earliestStartAt: at(TUESDAY, "09:00") });
  const app = await openApp({ now: NOW, start: "new" });
  try {
    const view = screen(app);
    await openSavedWeek(app, saved(week([essay])));
    assert.deepEqual(await view.verdict(), ["Feasible", FITS]);
    await openSavedWeek(app, saved(week([essay, lab(MONDAY)])));
    assert.deepEqual(await view.verdict(), ["Feasible", FITS, "1 block is outside 9 AM to 8 PM."]);
    await openSavedWeek(app, saved(week([essay, lab(MONDAY), lab(TUESDAY)])));
    assert.deepEqual(await view.verdict(), ["Feasible", FITS, "2 blocks are outside 9 AM to 8 PM."]);
    assert.equal(await view.review(), FITS);

    // 8 AM is what an early bird asks for.
    await view.rhythm.selectOption("early-bird");
    assert.deepEqual(await view.verdict(), ["Feasible", FITS]);
    await view.rhythm.selectOption("night-owl");
    assert.deepEqual(await view.verdict(), ["Feasible", FITS, "2 blocks are outside 9 AM to 10 PM."]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
