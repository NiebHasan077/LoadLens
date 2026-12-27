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

/** A deadline as a model reports it: its day, and what else the student says about it. */
function deadline(date: string, said: { time?: string; partOfDay?: string; doneBy?: string } = {}) {
  return { date, time: null, partOfDay: null, doneBy: "end", ...said };
}

function rawDraft() {
  return {
    draft: {
      title: "Study for the database exam",
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadline: deadline("2026-09-17", { time: "09:30" }),
      estimatedMinutes: 180,
      priority: "must",
      splittingAllowed: true,
      minimumBlockMinutes: 60,
      preferredLocation: "home",
    },
    explicitFields: [
      "title",
      "deadline",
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
  value.explicitFields = ["title", "deadline"];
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
  for (const [date, time] of [["2026-09-20", "23:59"], ["2026-10-01", "10:00"]]) {
    const { draft } = parseTaskDraftOutput(withDraft({ deadline: deadline(date, { time }) }), context);
    assert.equal(draft.deadlineAt, `${date}T${time}:00-05:00`);
  }
  assert.throws(
    () => parseTaskDraftOutput(withStart({
      earliestStartAt: "2026-09-21T08:00:00-05:00",
      deadline: deadline("2026-09-23", { time: "08:00" }),
    }), context),
    /outside the planning horizon/,
  );
});

test("a time without an offset is one on the student's own clock", () => {
  const { draft } = parseTaskDraftOutput(withStart({ earliestStartAt: "2026-09-15T13:00" }), context);
  assert.equal(draft.earliestStartAt, "2026-09-15T13:00:00-05:00");
  assert.equal(draft.deadlineAt, "2026-09-17T09:30:00-05:00");
  // Neither a day that its month does not have nor a time that no clock shows is a deadline.
  for (const wrong of [
    deadline("2026-09-31"),
    deadline("Thursday"),
    deadline("2026-09-17", { time: "25:00" }),
    deadline("2026-09-17", { time: "9:30 AM" }),
  ]) {
    assert.throws(
      () => parseTaskDraftOutput(withDraft({ deadline: wrong }), context),
      /Deadline is invalid$/,
      JSON.stringify(wrong),
    );
  }
});

test("a deadline without an hour gets one from LoadLens, which says so", () => {
  const read = (said: Parameters<typeof deadline>[1]) => {
    const { chosenHour, draft } = parseTaskDraftOutput(withDraft({ deadline: deadline("2026-09-17", said) }), context);
    return [draft.deadlineAt, chosenHour];
  };
  const cases: Array<[Parameters<typeof deadline>[1], string, string]> = [
    // "by Thursday", and "before Thursday"
    [{}, "2026-09-17T23:59:00-05:00", "the end of that day"],
    [{ doneBy: "start" }, "2026-09-16T23:59:00-05:00", "the end of the day before"],
    // "before Thursday morning", and "on Thursday morning"
    [{ partOfDay: "morning", doneBy: "start" }, "2026-09-17T08:00:00-05:00", "the start of that morning"],
    [{ partOfDay: "morning" }, "2026-09-17T12:00:00-05:00", "the end of that morning"],
    [{ partOfDay: "afternoon", doneBy: "start" }, "2026-09-17T12:00:00-05:00", "the start of that afternoon"],
    [{ partOfDay: "afternoon" }, "2026-09-17T17:00:00-05:00", "the end of that afternoon"],
    [{ partOfDay: "evening", doneBy: "start" }, "2026-09-17T17:00:00-05:00", "the start of that evening"],
    [{ partOfDay: "evening" }, "2026-09-17T23:59:00-05:00", "the end of that evening"],
  ];
  for (const [said, ...expected] of cases) assert.deepEqual(read(said), expected, JSON.stringify(said));
  // A clock time is the student's own, whatever else the model says about the day.
  assert.deepEqual(read({ time: "09:30", partOfDay: "morning", doneBy: "start" }), ["2026-09-17T09:30:00-05:00", null]);
});

test("LoadLens chooses no hour that leaves no time for the work, and the form asks for it", () => {
  const thursdayAtTen = { ...context, horizonStartAt: "2026-09-17T10:00:00-05:00" };
  const read = (said: Parameters<typeof deadline>[1], earliestStartAt: string | null = null) => {
    const { chosenHour, draft, missingFields } = parseTaskDraftOutput(
      withStart({ earliestStartAt, deadline: deadline("2026-09-17", said) }),
      thursdayAtTen,
    );
    return [draft.deadlineAt, chosenHour, missingFields.includes("deadlineAt")];
  };
  const none = [null, null, true];
  assert.deepEqual(read({ partOfDay: "morning", doneBy: "start" }), none);
  assert.deepEqual(read({ doneBy: "start" }), none);
  assert.deepEqual(read({ partOfDay: "morning" }), ["2026-09-17T12:00:00-05:00", "the end of that morning", false]);
  assert.deepEqual(read({ partOfDay: "afternoon" }, "2026-09-17T17:00:00-05:00"), none);
  assert.deepEqual(read({}, "2026-09-17T17:00:00-05:00"), ["2026-09-17T23:59:00-05:00", "the end of that day", false]);
});

test("a deadline that the student did not name stays empty", () => {
  const value = { ...withDraft({ deadline: deadline("2026-09-17") }), explicitFields: ["title"] };
  const { chosenHour, draft, missingFields } = parseTaskDraftOutput(value, context);
  assert.deepEqual([draft.deadlineAt, chosenHour, missingFields.includes("deadlineAt")], [null, null, true]);
  assert.equal(parseTaskDraftOutput(withDraft({ deadline: null }), context).draft.deadlineAt, null);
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
    () => parseTaskDraftOutput(withDraft({ deadline: deadline("2026-09-14", { time: "07:30" }) }), context),
    /outside the planning horizon/,
  );
});

test("the task draft output format comes from its one definition, and changes only on purpose", () => {
  assert.deepEqual(TASK_DRAFT_FIELDS, [
    "title",
    "earliestStartAt",
    "deadline",
    "estimatedMinutes",
    "priority",
    "splittingAllowed",
    "minimumBlockMinutes",
    "preferredLocation",
  ]);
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
          deadline: {
            anyOf: [
              {
                type: "object",
                additionalProperties: false,
                properties: {
                  date: { type: "string", description: "The day that the student names, as YYYY-MM-DD." },
                  time: {
                    type: ["string", "null"],
                    description: "The clock time that the student gives, as HH:MM from 00:00 to 23:59, otherwise null.",
                  },
                  partOfDay: {
                    anyOf: [{ type: "string", enum: ["morning", "afternoon", "evening"] }, { type: "null" }],
                    description: "The part of that day that the student names, otherwise null.",
                  },
                  doneBy: {
                    type: "string",
                    enum: ["start", "end"],
                    description:
                      "start when the work has to be done before that day, or that part of it, begins, " +
                      "and end when it may still be done in it.",
                  },
                },
                required: ["date", "time", "partOfDay", "doneBy"],
              },
              { type: "null" },
            ],
            description: "When the work has to be done, as soon as the student names the day, otherwise null.",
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
  delete (missing.draft as Partial<typeof missing.draft>).deadline;
  const cases: Array<[unknown, RegExp]> = [
    [{ ...rawDraft(), extra: true }, /extra is not part of the contract$/],
    [withDraft({ mood: "tired" }), /draft\.mood is not part of the contract$/],
    [missing, /draft\.deadline is missing$/],
    [withDraft({ deadline: deadline("2026-09-17", { doneBy: "noon" }) }), /draft\.deadline\.doneBy must be one of: start, end$/],
    [withDraft({ priority: "urgent" }), /draft\.priority must be one of: must, should, could$/],
    [withDraft({ splittingAllowed: "yes" }), /draft\.splittingAllowed must be true or false$/],
    [withDraft({ estimatedMinutes: 90.5 }), /draft\.estimatedMinutes must be an integer$/],
    [withDraft({ preferredLocation: "library" }), /draft\.preferredLocation must be one of: /],
    [{ ...rawDraft(), explicitFields: ["title", "mood"] }, /explicitFields\[1\] must be one of: /],
    [withDraft({ title: " " }), /Invalid task title$/],
    [withDraft({ title: "x".repeat(121) }), /Invalid task title$/],
    [withDraft({ earliestStartAt: "soon" }), /Earliest start is invalid$/],
    [withDraft({ deadline: "next week" }), /draft\.deadline must be an object$/],
    [withDraft({ estimatedMinutes: 0 }), /Invalid task duration$/],
    [withDraft({ estimatedMinutes: 1441 }), /Invalid task duration$/],
    [withDraft({ minimumBlockMinutes: 721 }), /Invalid minimum block$/],
  ];
  for (const [value, message] of cases) {
    // assert.throws matches a RegExp against the error's name and message together.
    assert.throws(() => parseTaskDraftOutput(value, context), message);
  }
});
