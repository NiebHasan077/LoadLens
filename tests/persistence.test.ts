import assert from "node:assert/strict";
import test from "node:test";
import {
  isCoursePlannerSnapshot,
  isWeeklyPlannerSnapshot,
} from "../lib/loadlens/persistence.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";

test("recognizes the weekly planner snapshot written by LoadLens", () => {
  const scenario = createDemoScenario();
  const plan = buildPlan({
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  });

  assert.equal(
    isWeeklyPlannerSnapshot({
      settings: scenario.settings,
      coreFixedEvents: scenario.coreFixedEvents,
      routineExceptions: {},
      tasks: scenario.tasks,
      drafts: scenario.drafts,
      plan,
      acceptedPlan: null,
      planSource: "deterministic",
      claudeExplanation: null,
      claudeQualityScore: null,
      claudeGenerationAttempts: null,
      workspaceView: "courses",
    }),
    true,
  );
});

test("rejects incomplete saved planner records", () => {
  assert.equal(isWeeklyPlannerSnapshot({ planSource: "claude" }), false);
  assert.equal(
    isCoursePlannerSnapshot({ selectedIds: ["cs-2500-a"], commitments: "bad" }),
    false,
  );
});

test("recognizes a course-planner draft snapshot", () => {
  assert.equal(
    isCoursePlannerSnapshot({
      selectedIds: ["cs-2500-a"],
      commitments: [
        {
          id: "sports",
          title: "Afternoon sports",
          effort: "moderate",
          source: "student",
          meetings: [{ day: 2, startMinute: 960, endMinute: 1020 }],
        },
      ],
    }),
    true,
  );
});
