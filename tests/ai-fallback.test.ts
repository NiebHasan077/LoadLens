import assert from "node:assert/strict";
import test from "node:test";
import {
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
} from "../lib/server/ai-errors.ts";
import { callClaudeStructured } from "../lib/server/structured-provider.ts";
import {
  captureUsageLog,
  type CapturedCall,
  claudeError,
  claudeReply,
  neverAnswers,
  openRouterReply,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// The fallback provider answers only after the primary provider was rate
// limited, overloaded or timed out. These tests pin down each branch at the
// level of the requests that leave the server. Which settings make a provider the
// fallback is in ai-provider.test.ts.

const schema = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
} as const;

const callOptions = {
  system: "Return the requested fixture.",
  payload: { request: "fixture" },
  schema,
  openRouterMaxTokens: 400,
  route: "schedule",
} as const;

const claudeWithFallback = {
  ANTHROPIC_API_KEY: "sk-ant-test",
  OPENROUTER_API_KEY: "sk-or-test",
  AI_FALLBACK_PROVIDER: "openrouter",
} as const;

const isOpenRouter = (call: CapturedCall) => call.url.includes("openrouter.ai");
const providersCalled = (calls: CapturedCall[]) =>
  calls.map((call) => (isOpenRouter(call) ? "openrouter" : "claude"));

async function rejection(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to reject");
}

test("a Claude request that meets a rate limit, an overload or Claude's own time limit is answered by OpenRouter", async () => {
  const busy = [[429, "rate_limit_error"], [529, "overloaded_error"], [504, "timeout_error"]] as const;
  for (const [status, type] of busy) {
    const restoreEnvironment = withEnvironment({
      ...claudeWithFallback,
      OPENROUTER_MODEL: "vendor/fallback-model",
    });
    const fetchStub = stubFetch((call) =>
      isOpenRouter(call) ? openRouterReply({ ok: true }) : claudeError(status, type, "busy")
    );
    const log = captureUsageLog();
    const repeatedPayload = { week: "the same for a whole chat" };
    try {
      assert.deepEqual(await callClaudeStructured({ ...callOptions, repeatedPayload }), { ok: true });
      assert.deepEqual(providersCalled(fetchStub.calls), ["claude", "openrouter"]);
      const [claudeCall, openRouterCall] = fetchStub.calls;
      // Each provider gets its own key and its own model, and the same request.
      assert.equal(claudeCall.headers.get("authorization"), "Bearer sk-ant-test");
      assert.equal(openRouterCall.headers.get("authorization"), "Bearer sk-or-test");
      assert.equal(claudeCall.body.model, "claude-opus-5-5");
      assert.equal(openRouterCall.body.model, "vendor/fallback-model");
      const messages = openRouterCall.body.messages as Array<{ role: string; content: string }>;
      assert.equal(messages[0].content, callOptions.system);
      assert.equal(messages[1].content, JSON.stringify({ ...repeatedPayload, ...callOptions.payload }));
      assert.deepEqual(
        log.records().map(({ provider, status: logged, error }) => ({ provider, logged, error })),
        [
          { provider: "claude", logged: status, error: "ClaudeServiceError" },
          { provider: "openrouter", logged: null, error: null },
        ],
      );
    } finally {
      log.restore();
      fetchStub.restore();
      restoreEnvironment();
    }
  }
});

test("a Claude request that times out is answered by OpenRouter in the time that is left", async () => {
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  const fetchStub = stubFetch((call) =>
    isOpenRouter(call) ? openRouterReply({ ok: true }) : neverAnswers(call)
  );
  try {
    const startedAt = Date.now();
    assert.deepEqual(
      await callClaudeStructured({ ...callOptions, primaryTimeoutMs: 100, timeoutMs: 10_000 }),
      { ok: true },
    );
    assert.deepEqual(providersCalled(fetchStub.calls), ["claude", "openrouter"]);
    assert.ok(Date.now() - startedAt < 2_000);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a timeout that used the whole time budget is not followed by a fallback call", async () => {
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  const fetchStub = stubFetch((call) =>
    isOpenRouter(call) ? openRouterReply({ ok: true }) : neverAnswers(call)
  );
  try {
    const error = await rejection(() => callClaudeStructured({ ...callOptions, timeoutMs: 150 }));
    assert.ok(error instanceof ClaudeServiceError);
    assert.match(error.message, /timed out/);
    assert.equal(error.timedOut, true);
    assert.deepEqual(providersCalled(fetchStub.calls), ["claude"]);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the fallback call never outlives the caller's time budget", async () => {
  // Claude uses 600 ms of an 1,800 ms budget and times out. OpenRouter never
  // answers, so it must be cut off at about 1,800 ms in all, not 600 plus a
  // fresh 1,800.
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  const fetchStub = stubFetch(neverAnswers);
  try {
    const startedAt = Date.now();
    const error = await rejection(() =>
      callClaudeStructured({ ...callOptions, primaryTimeoutMs: 600, timeoutMs: 1_800 })
    );
    // The fallback failed too, so the caller is told about the primary's failure.
    assert.ok(error instanceof ClaudeServiceError);
    assert.equal(error.timedOut, true);
    assert.deepEqual(providersCalled(fetchStub.calls), ["claude", "openrouter"]);
    const elapsedMs = Date.now() - startedAt;
    assert.ok(elapsedMs >= 1_700 && elapsedMs < 2_150, `took ${elapsedMs} ms`);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the primary's own limit can never be longer than the whole time budget", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(neverAnswers);
  try {
    const startedAt = Date.now();
    const error = await rejection(() =>
      callClaudeStructured({ ...callOptions, primaryTimeoutMs: 5_000, timeoutMs: 200 })
    );
    assert.ok(error instanceof ClaudeServiceError);
    assert.equal(error.timedOut, true);
    assert.ok(Date.now() - startedAt < 1_000);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("no other Claude outcome reaches the fallback provider", async () => {
  const outcomes: Array<[string, () => Response | Promise<Response>, number]> = [
    ["bad request", () => claudeError(400, "invalid_request_error", "bad"), 1],
    ["bad key", () => claudeError(401, "authentication_error", "bad"), 1],
    ["server error", () => claudeError(500, "api_error", "bad"), 1],
    ["not reachable", () => new Response("Bad gateway", { status: 502 }), 1],
    ["network failure", () => Promise.reject(new TypeError("fetch failed")), 1],
    ["refusal", () => claudeReply({}, { stop_reason: "refusal", stop_details: null, content: [] }), 1],
    ["truncated", () => claudeReply("{", { stop_reason: "max_tokens" }), 2],
    ["not JSON", () => claudeReply("no structured output"), 1],
  ];
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  try {
    for (const [label, reply, claudeCalls] of outcomes) {
      const fetchStub = stubFetch((call) =>
        isOpenRouter(call) ? openRouterReply({ ok: true }) : reply()
      );
      try {
        await rejection(() => callClaudeStructured(callOptions));
        assert.deepEqual(
          providersCalled(fetchStub.calls),
          Array.from({ length: claudeCalls }, () => "claude"),
          label,
        );
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("without a fallback that can be used, Claude answers on its own", async () => {
  const environments = [
    { ANTHROPIC_API_KEY: "sk-ant-test", OPENROUTER_API_KEY: "sk-or-test" },
    { ...claudeWithFallback, AI_FALLBACK_PROVIDER: "claude" },
    { ...claudeWithFallback, AI_FALLBACK_PROVIDER: "openruter" },
    { ...claudeWithFallback, OPENROUTER_MODEL: "no model" },
    { ANTHROPIC_API_KEY: "sk-ant-test", AI_FALLBACK_PROVIDER: "openrouter" },
  ];
  for (const environment of environments) {
    const restoreEnvironment = withEnvironment(environment);
    const fetchStub = stubFetch((call) =>
      isOpenRouter(call) ? openRouterReply({ ok: true }) : claudeError(429, "rate_limit_error", "busy")
    );
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeServiceError);
      assert.equal(error.status, 429);
      assert.deepEqual(providersCalled(fetchStub.calls), ["claude"]);
    } finally {
      fetchStub.restore();
      restoreEnvironment();
    }
  }
});

test("when the fallback fails too, a service failure reports the primary and an output failure reports itself", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  try {
    const bothDown = stubFetch((call) =>
      isOpenRouter(call)
        ? Response.json({ error: { code: 401, message: "bad key" } }, { status: 401 })
        : claudeError(429, "rate_limit_error", "busy")
    );
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeServiceError);
      assert.equal(error.status, 429);
      assert.equal(error.retryable, true);
      assert.deepEqual(providersCalled(bothDown.calls), ["claude", "openrouter"]);
      // The caller hears of Claude's rate limit only, so the log names the fallback that is broken.
      assert.deepEqual(warn.mock.calls.map((call) => call.arguments), [[
        "The AI fallback did not answer either",
        { provider: "openrouter", status: 401, providerCode: "401", timedOut: false },
      ]]);
    } finally {
      bothDown.restore();
    }

    const fallbackUnusable = stubFetch((call) =>
      isOpenRouter(call) ? openRouterReply("not json") : claudeError(429, "rate_limit_error", "busy")
    );
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeOutputError);
      assert.match(error.message, /OpenRouter/);
      assert.equal(warn.mock.callCount(), 1, "a fallback that answered is not reported as one that did not");
    } finally {
      fallbackUnusable.restore();
    }
  } finally {
    restoreEnvironment();
  }
});

test("each provider is asked with its own model and effort for the route", async () => {
  const restoreEnvironment = withEnvironment({
    ...claudeWithFallback,
    ANTHROPIC_MODEL: "claude-sonnet-5-5",
    ANTHROPIC_EFFORT: "xhigh",
    ANTHROPIC_COACH_MODEL: "claude-haiku-5-5",
    ANTHROPIC_COACH_EFFORT: "medium",
    OPENROUTER_MODEL: "vendor/schedule-model",
    OPENROUTER_EFFORT: "high",
    OPENROUTER_COACH_MODEL: "vendor/coach-model",
    OPENROUTER_COACH_EFFORT: "low",
  });
  try {
    for (
      const [route, claude, openRouter] of [
        ["schedule", ["claude-sonnet-5-5", "xhigh"], ["vendor/schedule-model", "high"]],
        ["coach", ["claude-haiku-5-5", "medium"], ["vendor/coach-model", "low"]],
      ] as const
    ) {
      const fetchStub = stubFetch((call) =>
        isOpenRouter(call) ? openRouterReply({ ok: true }) : claudeError(529, "overloaded_error", "busy")
      );
      try {
        await callClaudeStructured({ ...callOptions, route });
        const [claudeCall, openRouterCall] = fetchStub.calls;
        const { effort } = claudeCall.body.output_config as { effort: string };
        assert.deepEqual([claudeCall.body.model, effort], claude, route);
        const reasoning = openRouterCall.body.reasoning as { effort: string };
        assert.deepEqual([openRouterCall.body.model, reasoning.effort], openRouter, route);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("Claude can be the fallback when OpenRouter is the primary", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    AI_FALLBACK_PROVIDER: "claude",
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENROUTER_API_KEY: "sk-or-test",
    ANTHROPIC_COACH_MODEL: "claude-haiku-5-5",
    ANTHROPIC_COACH_EFFORT: "medium",
  });
  const fetchStub = stubFetch((call) =>
    isOpenRouter(call)
      ? Response.json({ error: { code: 429, message: "busy" } }, { status: 429 })
      : claudeReply({ ok: true })
  );
  try {
    assert.deepEqual(
      await callClaudeStructured({ ...callOptions, route: "coach" }),
      { ok: true },
    );
    assert.deepEqual(providersCalled(fetchStub.calls), ["openrouter", "claude"]);
    const claudeCall = fetchStub.calls[1];
    assert.equal(claudeCall.body.model, "claude-haiku-5-5");
    assert.equal((claudeCall.body.output_config as { effort: string }).effort, "medium");
    assert.equal(claudeCall.body.max_tokens, 4_000);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("with OpenRouter as the primary, a request goes on to Claude only when OpenRouter is too busy for it", async () => {
  const failed = (code: number) => () => Response.json({ error: { code, message: "no" } }, { status: code });
  // OpenRouter had begun to answer when the model failed.
  const failedLate = (code: number) => () => Response.json({ error: { code, message: "no" } });
  const failedInChoice = (code: number) => () =>
    openRouterReply("", { choices: [{ finish_reason: "error", error: { code, message: "no" } }] });
  const toClaude = ["openrouter", "claude"];
  const stays = ["openrouter"];
  const outcomes: Array<[string, () => Response, string[]]> = [
    ["OpenRouter's own time limit", failed(408), toClaude],
    ["rate limit", failed(429), toClaude],
    ["overload", failed(503), toClaude],
    ["the model's time limit", failed(504), toClaude],
    ["late overload", failedLate(503), toClaude],
    ["late rate limit", failedInChoice(429), toClaude],
    ["server error", failed(500), stays],
    // The AI Notice speaks of a service that is too busy, not of one that is down.
    ["model down", failed(502), stays],
    ["late model down", failedLate(502), stays],
    ["bad key", failed(401), stays],
    ["filtered", () =>
      openRouterReply("{", { choices: [{ finish_reason: "content_filter", message: { content: "" } }] }), stays],
    ["truncated", () =>
      openRouterReply("{", { choices: [{ finish_reason: "length", message: { content: "{" } }] }), stays],
    ["not JSON", () => openRouterReply("no structured output"), stays],
  ];
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    AI_FALLBACK_PROVIDER: "claude",
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  try {
    for (const [label, reply, expected] of outcomes) {
      const fetchStub = stubFetch((call) =>
        isOpenRouter(call) ? reply() : claudeReply({ ok: true })
      );
      try {
        const answered = await callClaudeStructured(callOptions).then(() => true, () => false);
        assert.equal(answered, expected === toClaude, label);
        assert.deepEqual(providersCalled(fetchStub.calls), expected, label);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("a rate limit on Claude's larger retry after a truncated answer still reaches the fallback", async () => {
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  let claudeRequests = 0;
  const fetchStub = stubFetch((call) => {
    if (isOpenRouter(call)) return openRouterReply({ ok: true });
    claudeRequests += 1;
    return claudeRequests === 1
      ? claudeReply("{", { stop_reason: "max_tokens" })
      : claudeError(429, "rate_limit_error", "busy");
  });
  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.deepEqual(providersCalled(fetchStub.calls), ["claude", "claude", "openrouter"]);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("OpenRouter reports a truncated and a filtered answer with the same errors as Claude", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  try {
    const cases = [
      ["length", ClaudeTruncatedError],
      ["content_filter", ClaudeRefusalError],
    ] as const;
    for (const [finishReason, errorClass] of cases) {
      const fetchStub = stubFetch(() =>
        openRouterReply("{", {
          choices: [{ finish_reason: finishReason, message: { content: "{" } }],
        })
      );
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof errorClass, finishReason);
        assert.equal(fetchStub.calls.length, 1, finishReason);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});
