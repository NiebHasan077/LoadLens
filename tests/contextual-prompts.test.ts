import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  buildCourseCoachContext,
  buildWeeklyCoachContext,
} from "../lib/loadlens/coach-context.ts";
import {
  contextualPromptSessionActions,
  selectCourseContextualPrompt,
  selectWeeklyContextualPrompt,
} from "../lib/loadlens/contextual-prompts.ts";
import {
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { SchedulingInput } from "../lib/loadlens/types.ts";
import {
  at,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  SUNDAY,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";
import { stubFetch } from "./helpers/provider-harness.ts";

function weeklyContext() {
  const scenario = createDemoScenario();
  return buildWeeklyCoachContext({
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
    plan: buildPlan({
      fixedEvents: scenario.fixedEvents,
      tasks: scenario.tasks,
      availability: scenario.availability,
      settings: scenario.settings,
    }),
  }, Date.now());
}

/** The card beside the title of the week, planned before it began and seen at a later time. */
function weeklyCardAt(input: SchedulingInput, now: string) {
  return selectWeeklyContextualPrompt(
    buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(now)),
  );
}

function courseContext() {
  return buildCourseCoachContext({
    selectedCourses: demoCourseSections.filter((course) =>
      defaultSelectedCourseIds.includes(
        course.id as (typeof defaultSelectedCourseIds)[number],
      ),
    ),
    commitments: demoWeeklyCommitments,
  });
}

test("selects the same validated contextual message for the same planner state", () => {
  const weekly = weeklyContext();
  const course = courseContext();
  assert.deepEqual(
    selectWeeklyContextualPrompt(structuredClone(weekly)),
    selectWeeklyContextualPrompt(structuredClone(weekly)),
  );
  assert.deepEqual(
    selectCourseContextualPrompt(structuredClone(course)),
    selectCourseContextualPrompt(structuredClone(course)),
  );
  assert.equal(selectWeeklyContextualPrompt(weekly).id, "weekly-load-balance");
  assert.equal(selectCourseContextualPrompt(course).id, "courses-tight-transitions");
});

test("midweek, the balance card is about the work still ahead", () => {
  const on = (date: string, id: string, minutes: number) =>
    task(id, minutes, { earliestStartAt: at(date, "16:00"), deadlineAt: at(date, "22:00") });
  const uneven = week([on(MONDAY, "essay", 240), on(FRIDAY, "lab", 180)]);
  const opening = weeklyCardAt(uneven, at(MONDAY, "07:30"));
  assert.equal(opening.title, "Monday is carrying the week.");
  assert.match(opening.body, /before the week begins/);

  const wednesday = weeklyCardAt(uneven, at(WEDNESDAY, "15:07"));
  assert.equal(wednesday.title, "Friday is carrying the rest of the week.");
  assert.doesNotMatch(wednesday.body, /before the week begins/);
  assert.match(wednesday.prompt, /Friday/);

  // On Wednesday evening the day's four hours are done, and two hours are left
  // on each day after it: nothing is uneven any more, whatever Wednesday held,
  // and an evening without work does not make the full days heavy.
  const evening = week([
    on(WEDNESDAY, "essay", 240),
    ...[THURSDAY, FRIDAY, SATURDAY, SUNDAY].map((date) => task(`reading ${date}`, 120, {
      earliestStartAt: at(date, "10:00"),
      deadlineAt: at(date, "12:00"),
    })),
  ]);
  assert.equal(weeklyCardAt(evening, at(WEDNESDAY, "15:07")).id, "weekly-load-balance");
  assert.equal(weeklyCardAt(evening, at(WEDNESDAY, "21:30")).id, "weekly-healthy-buffer");
});

test("a card names every day that ties for the busiest", () => {
  const evening = (date: string, minutes: number) =>
    task(`essay ${date}`, minutes, { earliestStartAt: at(date, "16:00"), deadlineAt: at(date, "22:00") });
  const card = weeklyCardAt(week([evening(MONDAY, 240), evening(FRIDAY, 240)]), at(MONDAY, "07:30"));
  assert.equal(card.title, "Monday and Friday are carrying the week.");
  assert.equal(card.prompt, "Why are Monday and Friday my busiest days, and where could I rebalance flexible work?");

  const section = demoCourseSections.find(({ id }) => id === "cs-2500-a")!;
  const pair = selectCourseContextualPrompt(buildCourseCoachContext({ selectedCourses: [section], commitments: [] }));
  assert.equal(pair.title, "Monday and Wednesday carry the most scheduled time.");
  assert.equal(pair.prompt, "Why are Monday and Wednesday my busiest days, and how balanced is this course draft?");
  const empty = selectCourseContextualPrompt(buildCourseCoachContext({ selectedCourses: [], commitments: [] }));
  assert.equal(empty.title, "Nothing is scheduled yet.");
});

test("the small-margin card allows for the days that are over", () => {
  const input = week([]);
  // From 1 PM on Sunday, 105 of 480 free minutes stay open, which is plenty for one afternoon.
  assert.equal(weeklyCardAt(input, at(SUNDAY, "13:00")).id, "weekly-healthy-buffer");
  // One free hour on the last day leaves little room, and so do six in a whole week.
  const busySunday = week([], [event("shift", at(SUNDAY, "12:00"), at(SUNDAY, "20:00"))]);
  assert.equal(weeklyCardAt(busySunday, at(SUNDAY, "13:00")).id, "weekly-low-buffer");
  const busyWeek = week([], [MONDAY, TUESDAY, WEDNESDAY, THURSDAY, FRIDAY, SATURDAY, SUNDAY].map((date) =>
    event(`shift ${date}`, at(date, "08:00"), at(date, date === SUNDAY ? "20:00" : "21:00"))));
  assert.equal(weeklyCardAt(busyWeek, at(MONDAY, "07:30")).id, "weekly-low-buffer");
});

test("prioritizes actionable conflict messages when a Course draft overlaps", () => {
  const context = buildCourseCoachContext({
    selectedCourses: demoCourseSections.filter((course) => [
      ...defaultSelectedCourseIds,
      "cs-5400-b",
    ].includes(course.id)),
    commitments: demoWeeklyCommitments,
  });
  const card = selectCourseContextualPrompt(context);
  assert.equal(card.id, "courses-conflict");
  assert.match(card.prompt, /conflicts/i);
});

test("contextual card selection and opening actions stay local until the student sends", async () => {
  const fetchStub = stubFetch(() => new Response());
  try {
    const card = selectWeeklyContextualPrompt(weeklyContext());
    const actions = contextualPromptSessionActions(card.prompt);
    assert.deepEqual(actions, [
      { type: "select-target", target: null },
      { type: "set-draft", draft: card.prompt },
    ]);
    assert.equal(fetchStub.calls.length, 0);
  } finally {
    fetchStub.restore();
  }
});

test("mobile decoration and reduced-motion safeguards are present", async () => {
  const css = await readFile(new URL("../app/coach.css", import.meta.url), "utf8");
  const mobile = css.match(/@media \(max-width: 820px\) \{([\s\S]*?)@media \(max-width: 560px\)/)?.[1] ?? "";
  const reducedMotion = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\}\s*$/)?.[1] ?? "";
  assert.match(mobile, /\.contextual-card-decoration\s*\{\s*display:\s*none;/);
  assert.match(reducedMotion, /\.contextual-card-copy button\s*\{\s*transition:\s*none;/);
  assert.doesNotMatch(css, /\.contextual-(?:coach-card|card-sticker|card-decoration)[^{]*\{[^}]*animation\s*:/s);
});
