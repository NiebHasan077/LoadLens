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
  });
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
  const originalFetch = globalThis.fetch;
  let requestCount = 0;
  globalThis.fetch = (async () => {
    requestCount += 1;
    return new Response();
  }) as typeof fetch;
  try {
    const card = selectWeeklyContextualPrompt(weeklyContext());
    const actions = contextualPromptSessionActions(card.prompt);
    assert.deepEqual(actions, [
      { type: "select-target", target: null },
      { type: "set-draft", draft: card.prompt },
    ]);
    assert.equal(requestCount, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("mobile decoration and reduced-motion safeguards are present", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const mobile = css.match(/@media \(max-width: 820px\) \{([\s\S]*?)@media \(max-width: 560px\)/)?.[1] ?? "";
  const reducedMotion = css.match(/@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\}\s*$/)?.[1] ?? "";
  assert.match(mobile, /\.contextual-card-decoration\s*\{\s*display:\s*none;/);
  assert.match(reducedMotion, /\.contextual-card-copy button\s*\{\s*transition:\s*none;/);
  assert.doesNotMatch(css, /\.contextual-(?:coach-card|card-sticker|card-decoration)[^{]*\{[^}]*animation\s*:/s);
});
