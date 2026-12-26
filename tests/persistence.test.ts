import assert from "node:assert/strict";
import test from "node:test";
import {
  isCoursePlannerSnapshot,
  isWeeklyPlannerSnapshot,
} from "../lib/loadlens/persistence.ts";
import { newWeekAfter } from "../lib/loadlens/new-week.ts";
import { demoWeek } from "../lib/loadlens/starting-week.ts";

test("recognizes the weekly planner snapshot written by LoadLens, with and without what it may hold", () => {
  const { drafts, ...week } = demoWeek();
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts }), true);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, nextWeek: week }), true);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, calendarDecisions: ["2026-12-26T18:00:00Z survey"] }), true);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, wishes: "Keep Friday light" }), true);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, planSource: "claude", localPlan: week.plan }), true);
  const { handover } = newWeekAfter({ ...week, drafts }, Date.parse(week.settings.horizonEndAt));
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, handover }), true);
});

test("rejects incomplete saved planner records", () => {
  assert.equal(isWeeklyPlannerSnapshot({ planSource: "claude" }), false);
  const { drafts, ...week } = demoWeek();
  assert.equal(isWeeklyPlannerSnapshot(week), false);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, nextWeek: { ...week, tasks: null } }), false);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, calendarDecisions: "all" }), false);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, wishes: ["Keep Friday light"] }), false);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, planSource: "claude", localPlan: null }), false);
  assert.equal(isWeeklyPlannerSnapshot({ ...week, drafts, handover: "all of it" }), false);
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
