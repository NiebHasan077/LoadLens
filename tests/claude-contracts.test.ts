import assert from "node:assert/strict";
import test from "node:test";
import {
  parseTaskDraftOutput,
  TASK_DRAFT_FIELDS,
  TASK_DRAFT_SCHEMA,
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

function withDraft(change: Record<string, unknown>) {
  const value = rawDraft();
  return { ...value, draft: { ...value.draft, ...change } };
}

function withStart(change: Record<string, unknown>) {
  const value = withDraft(change);
  return { ...value, explicitFields: [...value.explicitFields, "earliestStartAt"] };
}

test("a task may be due after the week, if it can start in it", () => {
  // Sunday 11:59 PM, after the last study hour of the week, and a day of another month.
  for (const deadlineAt of ["2026-09-20T23:59:00-05:00", "2026-10-01T10:00:00-05:00"]) {
    assert.equal(parseTaskDraftOutput(withDraft({ deadlineAt }), context).draft.deadlineAt, deadlineAt);
  }
  assert.throws(
    () => parseTaskDraftOutput(withStart({
      earliestStartAt: "2026-09-21T08:00:00-05:00",
      deadlineAt: "2026-09-23T08:00:00-05:00",
    }), context),
    /outside the planning horizon/,
  );
});

test("a time without an offset is one on the student's own clock", () => {
  const { draft } = parseTaskDraftOutput(withStart({
    earliestStartAt: "2026-09-15T13:00",
    deadlineAt: "2026-09-17T09:30:00",
  }), context);
  assert.equal(draft.earliestStartAt, "2026-09-15T13:00:00-05:00");
  assert.equal(draft.deadlineAt, "2026-09-17T09:30:00-05:00");
  // Neither a day alone nor one that its month does not have says when something is due.
  for (const deadlineAt of ["2026-09-17", "2026-09-31T09:30:00-05:00", "2026-09-31T09:30", "2026-09-17T25:00"]) {
    assert.throws(() => parseTaskDraftOutput(withDraft({ deadlineAt }), context), /Deadline is invalid$/, deadlineAt);
  }
});

test("a start before the planning context begins means its beginning", () => {
  // Midweek the context begins at the next quarter hour, so "from today" is earlier than that.
  const { draft } = parseTaskDraftOutput(
    withStart({ earliestStartAt: "2026-09-14T00:00:00-05:00" }),
    context,
  );
  assert.equal(draft.earliestStartAt, context.horizonStartAt);
  assert.equal(draft.deadlineAt, "2026-09-17T09:30:00-05:00");
  // A deadline that has passed leaves no time for the work, so it is still refused.
  assert.throws(
    () => parseTaskDraftOutput(withDraft({ deadlineAt: "2026-09-14T07:30:00-05:00" }), context),
    /outside the planning horizon/,
  );
});

test("the task draft output format comes from its one definition, unchanged for the model", () => {
  assert.deepEqual(TASK_DRAFT_FIELDS, [
    "title",
    "earliestStartAt",
    "deadlineAt",
    "estimatedMinutes",
    "priority",
    "splittingAllowed",
    "minimumBlockMinutes",
    "preferredLocation",
  ]);
  // The format the model received before S3, copied here so a change to it is deliberate.
  assert.deepEqual(TASK_DRAFT_SCHEMA, {
    type: "object",
    additionalProperties: false,
    properties: {
      draft: {
        type: "object",
        additionalProperties: false,
        properties: {
          title: {
            type: ["string", "null"],
            description: "Concise task title supported by the student's words, otherwise null.",
          },
          earliestStartAt: {
            type: ["string", "null"],
            description: "Explicit earliest start as ISO 8601 with timezone offset, otherwise null.",
          },
          deadlineAt: {
            type: ["string", "null"],
            description: "Explicit deadline as ISO 8601 with timezone offset, otherwise null.",
          },
          estimatedMinutes: {
            type: ["integer", "null"],
            description: "Explicit student-provided effort converted to minutes, otherwise null.",
          },
          priority: {
            anyOf: [{ type: "string", enum: ["must", "should", "could"] }, { type: "null" }],
          },
          splittingAllowed: {
            type: ["boolean", "null"],
            description:
              "Whether the student explicitly allowed or disallowed splitting, otherwise null.",
          },
          minimumBlockMinutes: {
            type: ["integer", "null"],
            description: "Explicit smallest work block converted to minutes, otherwise null.",
          },
          preferredLocation: {
            anyOf: [
              { type: "string", enum: ["campus", "home", "off-campus", "online"] },
              { type: "null" },
            ],
          },
        },
        required: [...TASK_DRAFT_FIELDS],
      },
      explicitFields: {
        type: "array",
        items: { type: "string", enum: [...TASK_DRAFT_FIELDS] },
        description: "Only fields directly supported by the student text.",
      },
    },
    required: ["draft", "explicitFields"],
  });
});

test("the task draft check names each wrong shape and keeps the range checks", () => {
  const missing = rawDraft();
  delete (missing.draft as Partial<typeof missing.draft>).deadlineAt;
  const cases: Array<[unknown, RegExp]> = [
    [{ ...rawDraft(), extra: true }, /extra is not part of the contract$/],
    [withDraft({ mood: "tired" }), /draft\.mood is not part of the contract$/],
    [missing, /draft\.deadlineAt is missing$/],
    [withDraft({ priority: "urgent" }), /draft\.priority must be one of: must, should, could$/],
    [withDraft({ splittingAllowed: "yes" }), /draft\.splittingAllowed must be true or false$/],
    [withDraft({ estimatedMinutes: 90.5 }), /draft\.estimatedMinutes must be an integer$/],
    [withDraft({ preferredLocation: "library" }), /draft\.preferredLocation must be one of: /],
    [{ ...rawDraft(), explicitFields: ["title", "mood"] }, /explicitFields\[1\] must be one of: /],
    [withDraft({ title: " " }), /Invalid task title$/],
    [withDraft({ title: "x".repeat(121) }), /Invalid task title$/],
    [withDraft({ earliestStartAt: "soon" }), /Earliest start is invalid$/],
    [withDraft({ deadlineAt: "next week" }), /Deadline is invalid$/],
    [withDraft({ estimatedMinutes: 0 }), /Invalid task duration$/],
    [withDraft({ estimatedMinutes: 1441 }), /Invalid task duration$/],
    [withDraft({ minimumBlockMinutes: 721 }), /Invalid minimum block$/],
  ];
  for (const [value, message] of cases) {
    // assert.throws matches a RegExp against the error's name and message together.
    assert.throws(() => parseTaskDraftOutput(value, context), message);
  }
});
