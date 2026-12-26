import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import {
  AI_REQUEST_BUDGET_MS,
  browserWaitMs,
} from "../lib/loadlens/ai-time-budgets.ts";
import { ClaudeServiceError } from "../lib/server/ai-errors.ts";
import { COACH_REQUEST_TIMEOUT_MS } from "../lib/server/coach-handler.ts";
import {
  generateValidatedSchedule,
  SCHEDULE_MAX_ATTEMPTS,
  SCHEDULE_MIN_ATTEMPT_MS,
} from "../lib/server/schedule-attempts.ts";
import { callClaudeStructured } from "../lib/server/structured-provider.ts";
import {
  type CapturedCall,
  claudeReply,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// One AI request has one time budget. These tests pin down the budget of each
// route, that every attempt is given only what is left of it, and that the
// browser waits longer than the server can take.

const routes = ["coach", "taskDraft", "schedule"] as const;

const callOptions = {
  system: "Return the requested fixture.",
  payload: { request: "fixture" },
  schema: {
    type: "object",
    properties: { ok: { type: "boolean" } },
    required: ["ok"],
    additionalProperties: false,
  },
  openRouterMaxTokens: 400,
} as const;

function claudeTimeoutSeconds(calls: CapturedCall[]) {
  return calls
    .filter((call) => call.url.includes("api.anthropic.com"))
    .map((call) => Number(call.headers.get("x-stainless-timeout")));
}

/** A model call on a fake clock: it takes the time it is told to and no real time. */
function fakeModel(durationsMs: number[]) {
  let nowMs = 1_000_000;
  const given: Array<{ attempt: number; timeoutMs: number; repaired: boolean }> = [];
  return {
    given,
    now: () => nowMs,
    elapsedMs: () => nowMs - 1_000_000,
    callModel: async (call: { attempt: number; timeoutMs: number; repair?: unknown }) => {
      given.push({
        attempt: call.attempt,
        timeoutMs: call.timeoutMs,
        repaired: call.repair !== undefined,
      });
      const wanted = durationsMs[call.attempt - 1] ?? 0;
      if (wanted >= call.timeoutMs) {
        nowMs += call.timeoutMs;
        throw new ClaudeServiceError("The AI request timed out", true, undefined, undefined, true);
      }
      nowMs += wanted;
      return { attempt: call.attempt };
    },
  };
}

function neverValid(): never {
  throw new Error("Block overlaps a class");
}

test("the browser waits longer than the server's time budget on every AI route", () => {
  for (const route of routes) {
    assert.ok(AI_REQUEST_BUDGET_MS[route] > 0);
    assert.ok(
      browserWaitMs(route) > AI_REQUEST_BUDGET_MS[route],
      `${route}: the browser gives up after ${browserWaitMs(route)} ms`,
    );
  }
  assert.equal(COACH_REQUEST_TIMEOUT_MS, AI_REQUEST_BUDGET_MS.coach);
});

test("every AI request from the browser uses the shared waiting time", async () => {
  // The Weekly Planner is app/LoadLensApp.tsx and the parts in app/weekly-planner/.
  const parts = new URL("../app/weekly-planner/", import.meta.url);
  const weeklyFiles = [
    new URL("../app/LoadLensApp.tsx", import.meta.url),
    ...(await readdir(parts)).sort().map((name) => new URL(name, parts)),
  ];
  const weeklySources = await Promise.all(weeklyFiles.map((file) => readFile(file, "utf8")));
  const weekly = weeklySources.join("\n");
  // The Course Planner is app/CoursePlanner.tsx and the parts in app/course-planner/.
  const courseParts = new URL("../app/course-planner/", import.meta.url);
  const courseFiles = [
    new URL("../app/CoursePlanner.tsx", import.meta.url),
    ...(await readdir(courseParts)).sort().map((name) => new URL(name, courseParts)),
  ];
  const courseSources = await Promise.all(courseFiles.map((file) => readFile(file, "utf8")));
  const courses = courseSources.join("\n");

  for (const route of routes) {
    assert.ok(weekly.includes(`browserWaitMs("${route}")`), `Weekly Planner: ${route}`);
  }
  assert.ok(courses.includes('browserWaitMs("coach")'), "Course Planner: coach");
  for (const source of [...weeklySources, ...courseSources]) {
    assert.doesNotMatch(source, /[^a-zA-Z]fetch\("\/api\/claude\//);
    // Every timed request takes its waiting time from the shared budgets.
    assert.equal(
      source.split("fetchWithTimeout(").length,
      source.split("}, browserWaitMs(").length,
    );
  }
});

test("a call without its own limit gets its route's whole budget", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    for (const route of routes) {
      await callClaudeStructured({ ...callOptions, route });
    }
    assert.deepEqual(
      claudeTimeoutSeconds(fetchStub.calls),
      routes.map((route) => AI_REQUEST_BUDGET_MS[route] / 1_000),
    );
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("with a fallback configured the primary gets two thirds of the budget", async () => {
  const restoreEnvironment = withEnvironment({
    ANTHROPIC_API_KEY: "sk-ant-test",
    AI_FALLBACK_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured({ ...callOptions, route: "coach" });
    await callClaudeStructured({ ...callOptions, route: "schedule", timeoutMs: 60_000 });
    assert.deepEqual(claudeTimeoutSeconds(fetchStub.calls), [20, 40]);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("without a fallback the primary keeps the whole budget", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured({ ...callOptions, route: "schedule", timeoutMs: 60_000 });
    await callClaudeStructured({
      ...callOptions,
      route: "schedule",
      timeoutMs: 60_000,
      primaryTimeoutMs: 5_000,
    });
    assert.deepEqual(claudeTimeoutSeconds(fetchStub.calls), [60, 60]);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a time limit with a fraction is rounded down, and none left means a timeout", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    assert.deepEqual(
      await callClaudeStructured({ ...callOptions, route: "coach", timeoutMs: 2_500.5 }),
      { ok: true },
    );
    assert.deepEqual(claudeTimeoutSeconds(fetchStub.calls), [2]);

    for (const timeoutMs of [0, -5, 0.4]) {
      const error = await callClaudeStructured({ ...callOptions, route: "coach", timeoutMs })
        .catch((caught: unknown) => caught);
      assert.ok(error instanceof ClaudeServiceError, String(timeoutMs));
      assert.equal(error.timedOut, true, String(timeoutMs));
    }
    assert.equal(fetchStub.calls.length, 1, "nothing is sent with no time left");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("each schedule attempt is given only what is left of the budget", async () => {
  const model = fakeModel([50_000, 40_000, 5_000]);
  const error = await generateValidatedSchedule({
    budgetMs: 120_000,
    now: model.now,
    callModel: model.callModel,
    validate: neverValid,
  }).catch((caught: unknown) => caught);

  assert.deepEqual(model.given, [
    { attempt: 1, timeoutMs: 120_000, repaired: false },
    { attempt: 2, timeoutMs: 70_000, repaired: true },
    { attempt: 3, timeoutMs: 30_000, repaired: true },
  ]);
  assert.ok(error instanceof Error);
  assert.match(error.message, /Block overlaps a class/);
});

test("the worst case of a schedule request is its budget, whatever the attempts do", async () => {
  // Every attempt runs into its time limit or returns a plan that fails
  // validation. None of these cases may spend more than the one budget.
  const cases = [
    [200_000],
    [50_000, 200_000],
    [50_000, 50_000, 200_000],
    [40_000, 40_000, 39_000],
    [115_000, 1_000, 1_000],
  ];
  for (const durations of cases) {
    const model = fakeModel(durations);
    await generateValidatedSchedule({
      budgetMs: AI_REQUEST_BUDGET_MS.schedule,
      now: model.now,
      callModel: model.callModel,
      validate: neverValid,
    }).catch(() => undefined);

    assert.ok(
      model.elapsedMs() <= AI_REQUEST_BUDGET_MS.schedule,
      `${durations.join(", ")}: took ${model.elapsedMs()} ms`,
    );
    assert.ok(model.given.length <= SCHEDULE_MAX_ATTEMPTS);
  }
});

test("a repair attempt is not started when too little of the budget is left", async () => {
  const model = fakeModel([120_000 - SCHEDULE_MIN_ATTEMPT_MS + 1, 1_000]);
  const error = await generateValidatedSchedule({
    budgetMs: 120_000,
    now: model.now,
    callModel: model.callModel,
    validate: neverValid,
  }).catch((caught: unknown) => caught);

  assert.equal(model.given.length, 1);
  assert.ok(error instanceof Error);
  assert.match(error.message, /Block overlaps a class/);
});

test("the first valid schedule is returned with the number of attempts it took", async () => {
  const model = fakeModel([10_000, 10_000, 10_000]);
  const result = await generateValidatedSchedule({
    budgetMs: 120_000,
    now: model.now,
    callModel: model.callModel,
    validate: (output) => {
      if ((output as { attempt: number }).attempt < 2) throw new Error("Deadline missed");
      return "valid plan";
    },
  });

  assert.deepEqual(result, { value: "valid plan", attempts: 2 });
  assert.equal(model.given.length, 2);
});

test("a provider failure during an attempt ends the request at once", async () => {
  const model = fakeModel([50_000, 200_000, 1_000]);
  const error = await generateValidatedSchedule({
    budgetMs: 120_000,
    now: model.now,
    callModel: model.callModel,
    validate: neverValid,
  }).catch((caught: unknown) => caught);

  assert.ok(error instanceof ClaudeServiceError);
  assert.equal(error.timedOut, true);
  assert.equal(model.given.length, 2);
});
