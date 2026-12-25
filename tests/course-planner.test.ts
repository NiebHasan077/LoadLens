import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeCoursePlan,
  courseWorkloadForSlot,
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";

function selected(ids: readonly string[]) {
  return demoCourseSections.filter((course) => ids.includes(course.id));
}

test("offers a broad mock course catalogue for schedule exploration", () => {
  assert.ok(demoCourseSections.length >= 12);
  assert.ok(new Set(demoCourseSections.map((course) => course.id)).size === demoCourseSections.length);
});

test("default semester draft fits around fixed commitments", () => {
  const analysis = analyzeCoursePlan(
    selected(defaultSelectedCourseIds),
    demoWeeklyCommitments,
  );

  assert.equal(analysis.selectedCourseCount, 4);
  assert.equal(analysis.selectedCredits, 12);
  assert.equal(analysis.conflicts.length, 0);
  assert.deepEqual([analysis.busiestDays, analysis.busiestDayMinutes], [[0, 2], 300]);
  const empty = analyzeCoursePlan([], []);
  assert.deepEqual([empty.busiestDays, empty.busiestDayMinutes], [[], 0]);
});

test("detects a selected course-section overlap", () => {
  const analysis = analyzeCoursePlan(
    selected([...defaultSelectedCourseIds, "cs-5400-b"]),
    demoWeeklyCommitments,
  );

  assert.equal(analysis.conflicts.length, 2);
  assert.ok(
    analysis.conflicts.every(
      (conflict) =>
        [conflict.leftId, conflict.rightId].includes("cs-5200-a") &&
        [conflict.leftId, conflict.rightId].includes("cs-5400-b"),
    ),
  );
});

test("identifies lunch pressure created by tightly spaced sections", () => {
  const analysis = analyzeCoursePlan(
    selected(["is-6100-a", "cs-5800-a"]),
    [],
  );

  assert.deepEqual(analysis.lunchPressureDays, [1, 3]);
  assert.equal(analysis.tightTransitions, 2);
});

test("student weekly tasks participate in conflicts and heat intensity", () => {
  const groceryAndSports = [
    {
      id: "student-sports",
      title: "Afternoon sports",
      effort: "high" as const,
      source: "student" as const,
      meetings: [
        { day: 0 as const, startMinute: 540, endMinute: 600 },
        { day: 2 as const, startMinute: 960, endMinute: 1020 },
      ],
    },
  ];
  const courses = selected(["cs-2500-a"]);
  const analysis = analyzeCoursePlan(courses, groceryAndSports);
  const heat = courseWorkloadForSlot(0, 540, 30, courses, groceryAndSports);

  assert.equal(analysis.conflicts.length, 1);
  assert.equal(analysis.conflicts[0].rightId, "student-sports");
  assert.equal(heat.intensity, 255);
  assert.deepEqual(heat.labels, ["CS 2500 Data Structures", "Afternoon sports"]);
});
