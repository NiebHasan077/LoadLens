import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import {
  AI_PLAN_TARGET_MS,
  AI_REQUEST_BUDGET_MS,
  browserWaitMs,
} from "../lib/loadlens/ai-time-budgets.ts";
import { PlanRejection } from "../lib/loadlens/claude-schedule.ts";
import { ClaudeCancelledError, ClaudeServiceError } from "../lib/server/ai-errors.ts";
import { COACH_REQUEST_TIMEOUT_MS } from "../lib/server/coach-handler.ts";
import {
  generateValidatedSchedule,
  SCHEDULE_MAX_ATTEMPTS,
  SCHEDULE_MIN_ATTEMPT_MS,
  type ScheduleAttempt,
} from "../lib/server/schedule-attempts.ts";
import { callClaudeStructured } from "../lib/server/structured-provider.ts";
import {
  captureUsageLog,
  type CapturedCall,
  claudeReply,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// One AI request has one time budget. These tests pin down the budget of each
// route, that every attempt is given only what is left of it, and that the
// browser waits longer than the server can take.

const routes = ["coach", "taskDraft", "syllabus", "schedule"] as const;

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
  const repairs: Array<string | undefined> = [];
  return {
    given,
    repairs,
    now: () => nowMs,
    elapsedMs: () => nowMs - 1_000_000,
    callModel: async (call: ScheduleAttempt) => {
      given.push({
        attempt: call.attempt,
        timeoutMs: call.timeoutMs,
        repaired: call.repair !== undefined,
      });
      repairs.push(call.repair?.validationError);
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
  throw new PlanRejection("overlap", "Essay overlaps a class");
}

/** Turns down each answer before the one of this attempt. */
function validFrom(attempt: number) {
  return (output: unknown) => (output as { attempt: number }).attempt < attempt ? neverValid() : "valid plan";
}

/** Asks for a schedule on the fake clock: what came of it, and its line in the usage log. */
async function askForSchedule(
  durationsMs: number[],
  { signal, validate = neverValid }: { signal?: AbortSignal; validate?: (output: unknown) => string } = {},
) {
  const model = fakeModel(durationsMs);
  const log = captureUsageLog("ai_plan");
  try {
    const result = await generateValidatedSchedule({
      budgetMs: AI_REQUEST_BUDGET_MS.schedule,
      now: model.now,
      callModel: model.callModel,
      signal,
      validate,
    }).catch((error: unknown) => error);
    const lines = log.records();
    assert.equal(lines.length, 1, "one line for one AI plan");
    return { line: lines[0], model, result };
  } finally {
    log.restore();
  }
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

test("the browser asks the AI in one place, which waits as long as the shared waiting time says", async () => {
  const app = new URL("../app/", import.meta.url);
  const names = (await readdir(app, { recursive: true }))
    .filter((name) => /\.tsx?$/.test(name) && !name.startsWith("api/"));
  const sources = new Map(await Promise.all(names.map(
    async (name) => [name, await readFile(new URL(name, app), "utf8")] as const,
  )));
  const asking = [...sources].filter(([, source]) => source.includes("/api/claude/"));
  assert.deepEqual(asking.map(([name]) => name), ["ask-ai.ts"]);
  assert.match(asking[0][1], /fetchWithTimeout\(PATHS\[route\], [^]+\}, browserWaitMs\(route\)\);/);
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
  const { model, result } = await askForSchedule([50_000, 40_000, 5_000]);

  assert.deepEqual(model.given, [
    { attempt: 1, timeoutMs: 120_000, repaired: false },
    { attempt: 2, timeoutMs: 70_000, repaired: true },
    { attempt: 3, timeoutMs: 30_000, repaired: true },
  ]);
  assert.match(String(result), /No AI plan passed validation: overlap, overlap, overlap$/);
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
    const { model } = await askForSchedule(durations);
    assert.ok(
      model.elapsedMs() <= AI_REQUEST_BUDGET_MS.schedule,
      `${durations.join(", ")}: took ${model.elapsedMs()} ms`,
    );
    assert.ok(model.given.length <= SCHEDULE_MAX_ATTEMPTS);
  }
});

test("a repair attempt is not started when too little of the budget is left", async () => {
  const { model, result } = await askForSchedule([120_000 - SCHEDULE_MIN_ATTEMPT_MS + 1, 1_000]);

  assert.equal(model.given.length, 1);
  assert.match(String(result), /No AI plan passed validation: overlap$/);
});

test("the first valid schedule is returned with the number of attempts it took", async () => {
  const { model, result } = await askForSchedule([10_000, 10_000, 10_000], { validate: validFrom(2) });

  assert.deepEqual(result, { value: "valid plan", attempts: 2 });
  assert.equal(model.given.length, 2);
});

test("a provider failure during an attempt ends the request at once", async () => {
  const { model, result } = await askForSchedule([50_000, 200_000, 1_000]);

  assert.ok(result instanceof ClaudeServiceError);
  assert.equal(result.timedOut, true);
  assert.equal(model.given.length, 2);
});

test("the usage log says of each AI plan how long the student waited and what went wrong", async () => {
  const onTime = await askForSchedule([4_000, AI_PLAN_TARGET_MS - 4_000], { validate: validFrom(2) });
  assert.deepEqual(onTime.line, {
    event: "ai_plan",
    outcome: "ready",
    durationMs: AI_PLAN_TARGET_MS,
    attempts: 2,
    rejections: ["overlap"],
    isOnTarget: true,
  });

  const late = await askForSchedule([AI_PLAN_TARGET_MS + 1], { validate: validFrom(1) });
  assert.deepEqual([late.line.outcome, late.line.rejections, late.line.isOnTarget], ["ready", [], false]);

  // No plan is on target when there is none, however soon that is known.
  const failed = await askForSchedule([1_000, 1_000, 1_000]);
  assert.deepEqual(failed.line, {
    event: "ai_plan",
    outcome: "failed",
    durationMs: 3_000,
    attempts: 3,
    rejections: ["overlap", "overlap", "overlap"],
    isOnTarget: false,
  });

  const timedOut = await askForSchedule([50_000, 200_000]);
  assert.deepEqual(
    [timedOut.line.outcome, timedOut.line.attempts, timedOut.line.durationMs],
    ["failed", 2, AI_REQUEST_BUDGET_MS.schedule],
  );

  const cancelled = await askForSchedule([1_000], { signal: AbortSignal.abort() });
  assert.ok(cancelled.result instanceof ClaudeCancelledError);
  assert.deepEqual([cancelled.line.outcome, cancelled.line.attempts], ["cancelled", 0]);
});

test("what the student wrote reaches the model for a repair, and no log or error", async () => {
  const { line, model, result } = await askForSchedule([1_000, 1_000, 1_000]);
  assert.deepEqual(model.repairs, [undefined, "Essay overlaps a class", "Essay overlaps a class"]);
  assert.doesNotMatch(`${result} ${JSON.stringify(line)}`, /Essay/);

  const broken = await askForSchedule([1_000], { validate: () => { throw new TypeError("No Essay here"); } });
  assert.deepEqual(broken.line.rejections, ["unknown", "unknown", "unknown"]);
  assert.doesNotMatch(String(broken.result), /Essay/);
});
