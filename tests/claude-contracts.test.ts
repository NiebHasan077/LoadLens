import assert from "node:assert/strict";
import test from "node:test";
import {
  parseTaskDraftOutput,
  type TaskDraftContext,
} from "../lib/loadlens/claude-contracts.ts";

const context: TaskDraftContext = {
  timezone: "America/Chicago",
  horizonStartAt: "2026-09-14T08:00:00-05:00",
  horizonEndAt: "2026-09-20T21:00:00-05:00",
};

function rawDraft() {
  return {
    draft: {
      title: "Study for the database exam",
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadlineAt: "2026-09-17T09:30:00-05:00",
      estimatedMinutes: 180,
      priority: "must",
      splittingAllowed: true,
      minimumBlockMinutes: 60,
      preferredLocation: "home",
    },
    explicitFields: [
      "title",
      "deadlineAt",
      "estimatedMinutes",
      "priority",
      "splittingAllowed",
      "minimumBlockMinutes",
    ],
  };
}

test("nulls any task value Claude did not mark as explicitly stated", () => {
  const parsed = parseTaskDraftOutput(rawDraft(), context);
  assert.equal(parsed.draft.earliestStartAt, null);
  assert.equal(parsed.draft.preferredLocation, null);
  assert.deepEqual(parsed.missingFields, []);
});

test("requires student-owned scheduling fields instead of accepting guesses", () => {
  const value = rawDraft();
  value.explicitFields = ["title", "deadlineAt"];
  const parsed = parseTaskDraftOutput(value, context);

  assert.equal(parsed.draft.estimatedMinutes, null);
  assert.equal(parsed.draft.priority, null);
  assert.ok(parsed.missingFields.includes("estimatedMinutes"));
  assert.ok(parsed.missingFields.includes("priority"));
  assert.ok(parsed.missingFields.includes("splittingAllowed"));
});

test("rejects task dates outside the supplied planning horizon", () => {
  const value = rawDraft();
  value.draft.deadlineAt = "2026-10-01T10:00:00-05:00";
  assert.throws(
    () => parseTaskDraftOutput(value, context),
    /outside the planning horizon/,
  );
});
