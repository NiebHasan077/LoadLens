import assert from "node:assert/strict";
import test from "node:test";
import {
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  ClaudeUnavailableError,
} from "../lib/server/ai-errors.ts";
import { resolveFallbackProvider } from "../lib/server/ai-provider.ts";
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
// level of the requests that leave the server.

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

test("the fallback provider is named by AI_FALLBACK_PROVIDER and nothing else", () => {
  const keys = { ANTHROPIC_API_KEY: "sk-ant-test", OPENROUTER_API_KEY: "sk-or-test" };
  // Both keys present, no setting: no fallback.
  assert.equal(resolveFallbackProvider(keys, "claude"), null);
  assert.equal(resolveFallbackProvider({ ...keys, AI_FALLBACK_PROVIDER: "  " }, "claude"), null);
  assert.deepEqual(
    resolveFallbackProvider({ ...keys, AI_FALLBACK_PROVIDER: " OpenRouter " }, "claude"),
    { provider: "openrouter", apiKey: "sk-or-test" },
  );
  assert.deepEqual(
    resolveFallbackProvider({ ...keys, AI_FALLBACK_PROVIDER: "claude" }, "openrouter"),
    { provider: "claude", apiKey: "sk-ant-test" },
  );
  // Naming the primary again, or a provider with no usable key, means no fallback.
  assert.equal(resolveFallbackProvider({ ...keys, AI_FALLBACK_PROVIDER: "claude" }, "claude"), null);
  assert.equal(
    resolveFallbackProvider(
      { ANTHROPIC_API_KEY: "sk-ant-test", AI_FALLBACK_PROVIDER: "openrouter" },
      "claude",
    ),
    null,
  );
  assert.equal(
    resolveFallbackProvider(
      {
        ...keys,
        OPENROUTER_API_KEY: "replace_with_your_openrouter_key",
        AI_FALLBACK_PROVIDER: "openrouter",
      },
      "claude",
    ),
    null,
  );
  // A name that is not a provider is refused, as for AI_PROVIDER.
  assert.throws(
    () => resolveFallbackProvider({ ...keys, AI_FALLBACK_PROVIDER: "gemini" }, "claude"),
    (error: unknown) => {
      assert.ok(error instanceof ClaudeUnavailableError);
      assert.match(error.message, /AI_FALLBACK_PROVIDER/);
      return true;
    },
  );
});

test("a rate-limited or overloaded Claude request is answered by OpenRouter", async () => {
  for (const [status, type] of [[429, "rate_limit_error"], [529, "overloaded_error"]] as const) {
    const restoreEnvironment = withEnvironment({
      ...claudeWithFallback,
      OPENROUTER_MODEL: "vendor/fallback-model",
    });
    const fetchStub = stubFetch((call) =>
      isOpenRouter(call) ? openRouterReply({ ok: true }) : claudeError(status, type, "busy")
    );
    const log = captureUsageLog();
    try {
      assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
      assert.deepEqual(providersCalled(fetchStub.calls), ["claude", "openrouter"]);
      const [claudeCall, openRouterCall] = fetchStub.calls;
      // Each provider gets its own key and its own model, and the same request.
      assert.equal(claudeCall.headers.get("authorization"), "Bearer sk-ant-test");
      assert.equal(openRouterCall.headers.get("authorization"), "Bearer sk-or-test");
      assert.equal(claudeCall.body.model, "claude-opus-5-5");
      assert.equal(openRouterCall.body.model, "vendor/fallback-model");
      const messages = openRouterCall.body.messages as Array<{ role: string; content: string }>;
      assert.equal(messages[0].content, callOptions.system);
      assert.equal(messages[1].content, JSON.stringify(callOptions.payload));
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

test("an OpenRouter key alone does not make OpenRouter the fallback", async () => {
  const environments = [
    { ANTHROPIC_API_KEY: "sk-ant-test", OPENROUTER_API_KEY: "sk-or-test" },
    { ...claudeWithFallback, AI_FALLBACK_PROVIDER: "claude" },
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

test("an unknown AI_FALLBACK_PROVIDER makes no call at all", async () => {
  const restoreEnvironment = withEnvironment({ ...claudeWithFallback, AI_FALLBACK_PROVIDER: "gemini" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    const error = await rejection(() => callClaudeStructured(callOptions));
    assert.ok(error instanceof ClaudeUnavailableError);
    assert.equal(fetchStub.calls.length, 0);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("when the fallback fails too, a service failure reports the primary and an output failure reports itself", async () => {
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
    } finally {
      fallbackUnusable.restore();
    }
  } finally {
    restoreEnvironment();
  }
});

test("the caller's model and effort go to the primary only, and the fallback uses its own settings", async () => {
  const restoreEnvironment = withEnvironment({
    ...claudeWithFallback,
    OPENROUTER_MODEL: "vendor/schedule-model",
    OPENROUTER_EFFORT: "high",
    OPENROUTER_COACH_MODEL: "vendor/coach-model",
    OPENROUTER_COACH_EFFORT: "low",
  });
  try {
    for (
      const [route, model, effort] of [
        ["schedule", "vendor/schedule-model", "high"],
        ["coach", "vendor/coach-model", "low"],
      ] as const
    ) {
      const fetchStub = stubFetch((call) =>
        isOpenRouter(call) ? openRouterReply({ ok: true }) : claudeError(529, "overloaded_error", "busy")
      );
      try {
        await callClaudeStructured({
          ...callOptions,
          route,
          model: "claude-sonnet-5-5",
          effort: "xhigh",
        });
        const [claudeCall, openRouterCall] = fetchStub.calls;
        assert.equal(claudeCall.body.model, "claude-sonnet-5-5", route);
        assert.equal((claudeCall.body.output_config as { effort: string }).effort, "xhigh", route);
        assert.equal(openRouterCall.body.model, model, route);
        assert.deepEqual(openRouterCall.body.reasoning, { effort, exclude: true }, route);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("the Coach's fallback effort is medium on OpenRouter when nothing is configured", async () => {
  const restoreEnvironment = withEnvironment(claudeWithFallback);
  const fetchStub = stubFetch((call) =>
    isOpenRouter(call) ? openRouterReply({ ok: true }) : claudeError(529, "overloaded_error", "busy")
  );
  try {
    await callClaudeStructured({ ...callOptions, route: "coach", model: "claude-opus-5-5", effort: "low" });
    const openRouterCall = fetchStub.calls[1];
    assert.equal(openRouterCall.body.model, "google/gemini-3.7-flash");
    assert.deepEqual(openRouterCall.body.reasoning, { effort: "medium", exclude: true });
  } finally {
    fetchStub.restore();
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
      await callClaudeStructured({ ...callOptions, route: "coach", model: "vendor/coach-model" }),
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

test("with OpenRouter as the primary, only its rate limit reaches the Claude fallback", async () => {
  const outcomes: Array<[string, () => Response]> = [
    ["server error", () => Response.json({ error: { code: 500, message: "bad" } }, { status: 500 })],
    ["bad key", () => Response.json({ error: { code: 401, message: "bad" } }, { status: 401 })],
    ["filtered", () =>
      openRouterReply("{", { choices: [{ finish_reason: "content_filter", message: { content: "" } }] })],
    ["truncated", () =>
      openRouterReply("{", { choices: [{ finish_reason: "length", message: { content: "{" } }] })],
    ["not JSON", () => openRouterReply("no structured output")],
  ];
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    AI_FALLBACK_PROVIDER: "claude",
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  try {
    for (const [label, reply] of outcomes) {
      const fetchStub = stubFetch((call) =>
        isOpenRouter(call) ? reply() : claudeReply({ ok: true })
      );
      try {
        await rejection(() => callClaudeStructured(callOptions));
        assert.deepEqual(providersCalled(fetchStub.calls), ["openrouter"], label);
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
