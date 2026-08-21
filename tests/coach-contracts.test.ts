import assert from "node:assert/strict";
import test from "node:test";
import {
  COACH_MAX_MESSAGES,
  emptyCoachChanges,
  parseCoachModelOutput,
  parseCoachStructuredModelOutput,
  trimCoachMessages,
} from "../lib/loadlens/coach-contracts.ts";

test("parses the four model-generated Coach response branches", () => {
  assert.deepEqual(
    parseCoachModelOutput({
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
    }),
    {
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
    },
  );

  assert.equal(
    parseCoachModelOutput({
      type: "clarification",
      message: "Which study task do you mean?",
    }).type,
    "clarification",
  );
  assert.equal(
    parseCoachModelOutput({
      type: "limitation",
      message: "Please update one item at a time.",
    }).type,
    "limitation",
  );
  assert.equal(
    parseCoachModelOutput({
      type: "change_proposal",
      message: "Move Groceries to Thursday evening.",
      operation: "update",
      itemKind: "flexible-task",
      targetId: "groceries",
      changes: {
        ...emptyCoachChanges(),
        earliestStartAt: "2026-09-17T17:00:00-05:00",
        deadlineAt: "2026-09-17T19:00:00-05:00",
      },
    }).type,
    "change_proposal",
  );
});

test("normalizes the provider-compatible complete envelope into strict branches", () => {
  assert.deepEqual(
    parseCoachStructuredModelOutput({
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
      operation: "none",
      itemKind: "none",
      targetId: "none",
      changes: emptyCoachChanges(),
    }),
    {
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
    },
  );
  assert.equal(
    parseCoachStructuredModelOutput({
      type: "change_proposal",
      message: "Rename Groceries.",
      citedFactIds: [],
      operation: "update",
      itemKind: "flexible-task",
      targetId: "groceries",
      changes: { ...emptyCoachChanges(), title: "Weekly groceries" },
    }).type,
    "change_proposal",
  );
  assert.throws(() => parseCoachStructuredModelOutput({
    type: "limitation",
    message: "I cannot do that.",
    citedFactIds: [],
    operation: "delete",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: emptyCoachChanges(),
  }));
});

test("rejects malformed, extra-key, batch, and incomplete model output", () => {
  assert.throws(() => parseCoachModelOutput({
    type: "answer",
    message: "Monday is busiest.",
    citedFactIds: [],
  }), /citation/i);
  assert.throws(() => parseCoachStructuredModelOutput({
    type: "answer",
    message: "Monday is busiest.",
    citedFactIds: [],
    operation: "none",
    itemKind: "none",
    targetId: "none",
    changes: emptyCoachChanges(),
  }), /citation/i);
  assert.throws(() => parseCoachModelOutput({
    type: "answer",
    message: "Monday is busiest.",
    citedFactIds: [],
    hiddenAction: "move everything",
  }));
  assert.throws(() => parseCoachModelOutput({
    type: "change_proposal",
    message: "Move both tasks.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: ["groceries", "portfolio"],
    changes: emptyCoachChanges(),
  }));
  assert.throws(() => parseCoachModelOutput({
    type: "clarification",
  }));
  assert.throws(() => parseCoachModelOutput({
    type: "error",
    message: "I failed.",
  }));
});

test("keeps only the newest twenty bounded session messages", () => {
  const messages = Array.from({ length: COACH_MAX_MESSAGES + 3 }, (_, index) => ({
    role: index % 2 ? "coach" as const : "student" as const,
    text: `Message ${index}`,
  }));
  const trimmed = trimCoachMessages(messages);
  assert.equal(trimmed.length, COACH_MAX_MESSAGES);
  assert.equal(trimmed[0].text, "Message 3");
  assert.equal(trimmed.at(-1)?.text, "Message 22");
  assert.throws(() => trimCoachMessages([{ role: "student", text: "" }]));
  assert.throws(() => trimCoachMessages([{ role: "student", text: "x".repeat(1_001) }]));
});
