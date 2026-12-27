import assert from "node:assert/strict";
import test from "node:test";
import { asCoachEnvelope } from "./helpers/coach-envelope.ts";
import { TASK_DRAFT_SCHEMA } from "../lib/loadlens/claude-contracts.ts";
import { SYLLABUS_SCHEMA } from "../lib/loadlens/syllabus.ts";
import { CLAUDE_SCHEDULE_SCHEMA } from "../lib/loadlens/claude-schedule.ts";
import {
  COACH_CHANGE_KEYS,
  COACH_MAX_MESSAGES,
  COACH_MODEL_OUTPUT_SCHEMA,
  emptyCoachChanges,
  parseCoachStructuredModelOutput,
  trimCoachMessages,
} from "../lib/loadlens/coach-contracts.ts";

// These tests write responses in the readable branch form; the model sends
// the envelope, so each one is written as the envelope before it is checked.
function parseBranch(value: unknown) {
  return parseEnvelope(asCoachEnvelope(value));
}

function parseEnvelope(value: unknown) {
  return parseCoachStructuredModelOutput(value, "America/Chicago");
}

test("parses the four model-generated Coach response branches", () => {
  assert.deepEqual(
    parseBranch({
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
    }),
    {
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
      citedItemIds: [],
    },
  );

  assert.equal(
    parseBranch({
      type: "clarification",
      message: "Which study task do you mean?",
    }).type,
    "clarification",
  );
  assert.equal(
    parseBranch({
      type: "limitation",
      message: "Please update one item at a time.",
    }).type,
    "limitation",
  );
  assert.equal(
    parseBranch({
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
    parseEnvelope({
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
      citedItemIds: [],
      operation: "none",
      itemKind: "none",
      targetId: "none",
      changes: [],
    }),
    {
      type: "answer",
      message: "Monday carries the highest flexible load.",
      citedFactIds: ["weekly.busiest-day"],
      citedItemIds: [],
    },
  );
  assert.equal(
    parseEnvelope({
      type: "change_proposal",
      message: "Rename Groceries.",
      citedFactIds: [],
      citedItemIds: [],
      operation: "update",
      itemKind: "flexible-task",
      targetId: "groceries",
      changes: [{ field: "title", value: "Weekly groceries" }],
    }).type,
    "change_proposal",
  );
  assert.throws(() => parseEnvelope({
    type: "limitation",
    message: "I cannot do that.",
    citedFactIds: [],
    citedItemIds: [],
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
  // Four of a wish's fields are null for the kinds that do not need them.
  assert.ok(unionTypedParameters(CLAUDE_SCHEDULE_SCHEMA) <= 4);
  // The task draft's nullable fields stay under the limit; S3 revisits it.
  assert.ok(unionTypedParameters(TASK_DRAFT_SCHEMA) < 16);
  assert.ok(unionTypedParameters(SYLLABUS_SCHEMA) < 16);

  // To the type system the schema is plain JSON; this test reads the parts it checks.
  const { changes } = (COACH_MODEL_OUTPUT_SCHEMA as {
    properties: {
      changes: {
        type: string;
        items: {
          required: string[];
          additionalProperties: boolean;
          properties: { field: { enum: string[] } };
        };
      };
    };
  }).properties;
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
    citedItemIds: [],
    operation,
    itemKind: "flexible-task",
    targetId: "groceries",
    changes,
  };
}

test("a change list becomes the same proposal, and each field keeps its checks", () => {
  const proposal = parseEnvelope(proposalEnvelope([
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

  const course = parseEnvelope({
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
    assert.throws(() => parseEnvelope(proposalEnvelope(changes)), message, JSON.stringify(changes));
  }
  for (const operation of ["delete", "cancel"]) {
    assert.throws(
      () => parseEnvelope(proposalEnvelope([{ field: "title", value: "Gone" }], operation)),
      new RegExp(`${operation} intent cannot contain changes`),
    );
    assert.throws(
      () => parseEnvelope({ ...proposalEnvelope([], operation), targetId: "none" }),
      new RegExp(`${operation} intent needs one target`),
    );
  }
});

test("a time that the model writes without an offset is one on the student's own clock", () => {
  const times = (changes: unknown) => {
    const proposal = parseEnvelope(proposalEnvelope(changes));
    assert.equal(proposal.type, "change_proposal");
    return proposal.type === "change_proposal" ? proposal.changes : null;
  };
  const changes = times([
    { field: "earliestStartAt", value: "2026-12-21T17:00" },
    { field: "deadlineAt", value: "2026-12-22T23:59:00Z" },
  ]);
  assert.equal(changes?.earliestStartAt, "2026-12-21T17:00:00-06:00");
  assert.equal(changes?.deadlineAt, "2026-12-22T23:59:00Z");
  for (const value of ["2026-12-32T17:00:00-06:00", "2026-11-31T17:00", "2026-12-21", "Monday at 5"]) {
    assert.throws(() => times([{ field: "deadlineAt", value }]), /Coach task window is invalid/, value);
    assert.throws(() => times([{ field: "startAt", value }]), /Coach event time is invalid/, value);
  }
});

test("rejects malformed, extra-key, batch, and incomplete model output", () => {
  assert.throws(() => parseBranch({
    type: "answer",
    message: "Monday is busiest.",
    citedFactIds: [],
  }), /citation/i);
  assert.throws(() => parseEnvelope({
    type: "answer",
    message: "Monday is busiest.",
    citedFactIds: [],
    citedItemIds: [],
    operation: "none",
    itemKind: "none",
    targetId: "none",
    changes: [],
  }), /citation/i);
  assert.throws(() => parseBranch({
    type: "answer",
    message: "Monday is busiest.",
    citedFactIds: ["weekly.busiest-day"],
    hiddenAction: "move everything",
  }), /hiddenAction is not part of the contract$/);
  assert.throws(() => parseBranch({
    type: "change_proposal",
    message: "Move both tasks.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: ["groceries", "portfolio"],
    changes: { ...emptyCoachChanges(), title: "Moved" },
  }), /targetId must be a string$/);
  assert.throws(() => parseBranch({
    type: "clarification",
  }));
  assert.throws(() => parseBranch({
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

test("an answer can rest on items of the calendar as well as on facts, and nothing else can", () => {
  const answer = (citedFactIds: string[], citedItemIds: string[]) =>
    parseBranch({ type: "answer", message: "You study for it on Tuesday.", citedFactIds, citedItemIds });
  assert.deepEqual(answer([], ["db-exam-study", "db-exam", "db-exam-study"]), {
    type: "answer",
    message: "You study for it on Tuesday.",
    citedFactIds: [],
    citedItemIds: ["db-exam-study", "db-exam"],
  });
  // A full week has three facts about each day, and more events than days.
  const many = (name: string) => Array.from({ length: 100 }, (_, index) => `${name}-${index}`);
  assert.equal(answer(many("weekly.fact"), many("event")).type, "answer");
  assert.throws(() => answer([], []), /citation/i);
  for (const type of ["clarification", "limitation"]) {
    assert.throws(() => parseBranch({ type, message: "Which one?", citedItemIds: ["db-exam"] }), /non-action response/);
  }
  assert.throws(() => parseBranch({
    type: "change_proposal",
    message: "Delete it.",
    citedItemIds: ["groceries"],
    operation: "delete",
    itemKind: "flexible-task",
    targetId: "groceries",
  }), /inconsistent/);
});

test("the Coach output format comes from its one definition, unchanged for the model", () => {
  // The format as the model receives it, copied here so that a change to it is deliberate.
  assert.deepEqual(COACH_MODEL_OUTPUT_SCHEMA, {
    type: "object",
    additionalProperties: false,
    properties: {
      type: { type: "string", enum: ["answer", "clarification", "change_proposal", "limitation"] },
      message: { type: "string" },
      citedFactIds: { type: "array", items: { type: "string" } },
      citedItemIds: { type: "array", items: { type: "string" } },
      operation: { type: "string", enum: ["none", "create", "update", "delete", "cancel"] },
      itemKind: {
        type: "string",
        enum: ["none", "fixed-event", "flexible-task", "waiting-deadline", "weekly-commitment"],
      },
      targetId: { type: "string" },
      changes: {
        type: "array",
        description:
          "Only the fields a create or update proposal sets, each once. Empty for every other response.",
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            field: { type: "string", enum: [...COACH_CHANGE_KEYS] },
            value: {
              description: "The new value, of the type that field takes.",
              anyOf: [
                { type: "string" },
                { type: "integer" },
                { type: "boolean" },
                { type: "array", items: { type: "integer" } },
              ],
            },
          },
          required: ["field", "value"],
        },
      },
    },
    required: ["type", "message", "citedFactIds", "citedItemIds", "operation", "itemKind", "targetId", "changes"],
  });
});

test("the Coach check accepts only the envelope and names each wrong shape", () => {
  const answer = {
    type: "answer",
    message: "Monday carries the highest flexible load.",
    citedFactIds: ["weekly.busiest-day"],
  };
  // The older branch form is no longer a second way in.
  assert.throws(() => parseEnvelope(answer), /unexpected shape: citedItemIds is missing$/);
  const envelope = asCoachEnvelope(answer) as Record<string, unknown>;
  assert.equal(parseEnvelope(envelope).type, "answer");
  const cases: Array<[unknown, RegExp]> = [
    [{ ...envelope, extra: true }, /unexpected shape: extra is not part of the contract$/],
    [{ ...envelope, targetId: 5 }, /unexpected shape: targetId must be a string$/],
    [{ ...envelope, type: "error" }, /unexpected shape: type must be one of: /],
    [proposalEnvelope([{ field: "title", value: "A", note: "B" }]), /changes\[0\]\.note is not part of the contract$/],
    [proposalEnvelope([{ field: "days", value: [0, 7] }]), /Coach weekdays are invalid$/],
    [proposalEnvelope([{ field: "days", value: [] }]), /Coach weekdays are invalid$/],
    [proposalEnvelope([{ field: "title", value: "x".repeat(121) }]), /Coach title is invalid$/],
    [proposalEnvelope([{ field: "effort", value: "extreme" }]), /Coach effort is invalid$/],
  ];
  for (const [value, message] of cases) {
    // assert.throws matches a RegExp against the error's name and message together.
    assert.throws(() => parseEnvelope(value), message);
  }
});
