import assert from "node:assert/strict";
import test from "node:test";
import { TASK_DRAFT_SCHEMA } from "../lib/loadlens/claude-contracts.ts";
import { CLAUDE_SCHEDULE_SCHEMA } from "../lib/loadlens/claude-schedule.ts";
import {
  COACH_CHANGE_KEYS,
  COACH_MAX_MESSAGES,
  COACH_MODEL_OUTPUT_SCHEMA,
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
      changes: [],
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
      changes: [{ field: "title", value: "Weekly groceries" }],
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
    changes: [],
  }));
});

/** Parameters that use anyOf, oneOf or a type array, which the provider limits per request. */
function unionTypedParameters(schema: unknown): number {
  if (Array.isArray(schema)) {
    return schema.reduce((sum: number, item) => sum + unionTypedParameters(item), 0);
  }
  if (typeof schema !== "object" || schema === null) return 0;
  const node = schema as Record<string, unknown>;
  const own = Array.isArray(node.anyOf) || Array.isArray(node.oneOf) || Array.isArray(node.type) ? 1 : 0;
  return own + Object.values(node).reduce((sum: number, child) => sum + unionTypedParameters(child), 0);
}

test("Coach changes are a list of field and value pairs, far under the provider's union limit", () => {
  // Structured outputs allow at most 16 union-typed parameters per request,
  // and each one adds compilation cost. The Coach schema used to have all 16.
  assert.ok(unionTypedParameters(COACH_MODEL_OUTPUT_SCHEMA) <= 2);
  assert.ok(unionTypedParameters(CLAUDE_SCHEDULE_SCHEMA) <= 2);
  // The task draft's nullable fields stay under the limit; S3 revisits it.
  assert.ok(unionTypedParameters(TASK_DRAFT_SCHEMA) < 16);

  const changes = COACH_MODEL_OUTPUT_SCHEMA.properties.changes;
  assert.equal(changes.type, "array");
  assert.deepEqual(changes.items.required, ["field", "value"]);
  assert.equal(changes.items.additionalProperties, false);
  assert.deepEqual(changes.items.properties.field.enum, [...COACH_CHANGE_KEYS]);
});

function proposalEnvelope(changes: unknown, operation = "update") {
  return {
    type: "change_proposal",
    message: "Update Groceries.",
    citedFactIds: [],
    operation,
    itemKind: "flexible-task",
    targetId: "groceries",
    changes,
  };
}

test("a change list becomes the same proposal, and each field keeps its checks", () => {
  const proposal = parseCoachStructuredModelOutput(proposalEnvelope([
    { field: "title", value: "Weekly groceries" },
    { field: "estimatedMinutes", value: 120 },
    { field: "priority", value: "must" },
    { field: "splittingAllowed", value: false },
  ]));
  assert.equal(proposal.type, "change_proposal");
  if (proposal.type !== "change_proposal") return;
  assert.deepEqual(proposal.changes, {
    ...emptyCoachChanges(),
    title: "Weekly groceries",
    estimatedMinutes: 120,
    priority: "must",
    splittingAllowed: false,
  });

  const course = parseCoachStructuredModelOutput({
    ...proposalEnvelope([{ field: "days", value: [0, 2] }, { field: "startMinute", value: 540 }]),
    itemKind: "weekly-commitment",
    targetId: "ta-hours",
  });
  assert.equal(course.type === "change_proposal" && course.changes.days?.join(","), "0,2");

  const rejected: Array<[unknown, RegExp]> = [
    [[{ field: "color", value: "blue" }], /field/i],
    [[{ field: "title", value: "A" }, { field: "title", value: "B" }], /twice/i],
    [[{ field: "title", value: null }], /value/i],
    [[{ field: "title", value: "Groceries", note: "extra" }], /shape/i],
    [[{ field: "estimatedMinutes", value: "two hours" }], /duration/i],
    [[{ field: "splittingAllowed", value: "yes" }], /splitting/i],
    [[{ field: "days", value: "Monday" }], /weekdays/i],
    [[{ field: "priority", value: "urgent" }], /priority/i],
    [{ title: "Weekly groceries" }, /shape/i],
    [[], /no changes/i],
  ];
  for (const [changes, message] of rejected) {
    assert.throws(() => parseCoachStructuredModelOutput(proposalEnvelope(changes)), message, JSON.stringify(changes));
  }
  assert.throws(
    () => parseCoachStructuredModelOutput(proposalEnvelope([{ field: "title", value: "Gone" }], "delete")),
    /cannot contain changes/,
  );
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
    changes: [],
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
