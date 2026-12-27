import assert from "node:assert/strict";
import test from "node:test";
import {
  callClaudeStructured,
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  ClaudeUnavailableError,
} from "../lib/server/structured-provider.ts";
import { CLAUDE_ROUTE_SETTINGS } from "../lib/server/ai-route-settings.ts";
import { callClaudeMessages } from "../lib/server/claude-adapter.ts";
import {
  captureUsageLog,
  claudeError,
  claudeReply,
  neverAnswers,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// These tests pin down what the provider module puts on the wire and how it
// reports each outcome.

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

const claudeEnvironment = {
  ANTHROPIC_API_KEY: "sk-ant-test",
  ANTHROPIC_MODEL: "claude-opus-5-5",
  ANTHROPIC_EFFORT: "medium",
} as const;

async function rejection(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  assert.fail("expected the call to reject");
}

test("sends Claude one structured-output request built from the call options", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(fetchStub.calls.length, 1);
    const [call] = fetchStub.calls;
    assert.equal(call.url, "https://api.anthropic.com/v1/messages");
    assert.equal(call.headers.get("authorization"), "Bearer sk-ant-test");
    assert.equal(call.headers.get("anthropic-version"), "2026-10-21");
    assert.doesNotMatch(JSON.stringify(call.body), /sk-ant-test/);
    assert.equal(call.body.model, "claude-opus-5-5");
    assert.deepEqual(call.body.system, [
      { type: "text", text: "Return the requested fixture.", cache_control: { type: "ephemeral" } },
    ]);
    assert.deepEqual(call.body.messages, [
      { role: "user", content: JSON.stringify({ request: "fixture" }) },
    ]);
    assert.deepEqual(call.body.thinking, { type: "adaptive" });
    assert.deepEqual(call.body.output_config, {
      effort: "medium",
      format: { type: "json_schema", schema },
    });
    assert.deepEqual(Object.keys(call.body).sort(), [
      "fallbacks",
      "max_tokens",
      "messages",
      "model",
      "output_config",
      "system",
      "thinking",
    ]);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("two requests share an identical cacheable prefix and differ only after it", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured(callOptions);
    await callClaudeStructured({ ...callOptions, payload: { request: "another week" } });
    const [first, second] = fetchStub.calls.map((call) => call.body);
    // Claude reads tools, then system, then messages, so everything before
    // the messages is the prefix the cache can serve. The fixed system prompt
    // carries the cache marker, and the student's data comes after it.
    const prefix = (body: Record<string, unknown>) =>
      JSON.stringify(Object.entries(body).filter(([key]) => key !== "messages"));
    assert.equal(prefix(first), prefix(second));
    assert.deepEqual(first.system, [
      { type: "text", text: callOptions.system, cache_control: { type: "ephemeral" } },
    ]);
    assert.notDeepEqual(first.messages, second.messages);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("what the next request repeats goes before the rest, with a cache marker of its own", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  const repeatedPayload = { week: "the same for a whole chat" };
  try {
    await callClaudeStructured({ ...callOptions, repeatedPayload });
    await callClaudeStructured({ ...callOptions, repeatedPayload, payload: { request: "the next question" } });
    const sent = (payload: object) => [{
      role: "user",
      content: [
        { type: "text", text: JSON.stringify(repeatedPayload), cache_control: { type: "ephemeral" } },
        { type: "text", text: JSON.stringify(payload) },
      ],
    }];
    assert.deepEqual(
      fetchStub.calls.map(({ body }) => body.messages),
      [sent(callOptions.payload), sent({ request: "the next question" })],
    );
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("uses claude-opus-5-5 when no model is configured", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured(callOptions);
    const [call] = fetchStub.calls;
    assert.equal(call.body.model, "claude-opus-5-5");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("each route sends Claude its own effort and output limit", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  const expected = [
    ["coach", "low", 4_000],
    ["taskDraft", "low", 2_000],
    ["syllabus", "medium", 16_000],
    ["schedule", "medium", 16_000],
  ] as const;
  try {
    for (const [route, effort, maxTokens] of expected) {
      await callClaudeStructured({ ...callOptions, route });
      const call = fetchStub.calls.at(-1);
      assert.equal(call?.body.max_tokens, maxTokens, route);
      assert.deepEqual(call?.body.output_config, {
        effort,
        format: { type: "json_schema", schema },
      }, route);
    }
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the route settings table holds the agreed effort and output limit", () => {
  // Asserted directly, because the adapter's 2,000-token floor would hide a
  // task-draft limit that was set too low.
  const agreed = Object.entries(CLAUDE_ROUTE_SETTINGS)
    .map(([route, { effort, maxTokens }]) => [route, effort, maxTokens]);
  assert.deepEqual(agreed, [
    ["coach", "low", 4_000],
    ["taskDraft", "low", 2_000],
    ["syllabus", "medium", 16_000],
    ["schedule", "medium", 16_000],
  ]);
});

test("accepts ANTHROPIC_EFFORT in any letter case and never forwards an unknown or disabled level", async () => {
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  const cases = [
    ["HIGH", "high"],
    [" Max ", "max"],
    ["disabled", "low"],
    ["turbo", "medium"],
    ["", "medium"],
  ] as const;
  try {
    for (const [configured, expected] of cases) {
      const restoreEnvironment = withEnvironment({
        ANTHROPIC_API_KEY: "sk-ant-test",
        ANTHROPIC_EFFORT: configured,
      });
      try {
        await callClaudeStructured(callOptions);
        const config = fetchStub.calls.at(-1)?.body.output_config as { effort: string };
        assert.equal(config.effort, expected, `ANTHROPIC_EFFORT=${JSON.stringify(configured)}`);
      } finally {
        restoreEnvironment();
      }
    }
  } finally {
    fetchStub.restore();
  }
});

test("ANTHROPIC_EFFORT steers the schedule route and no other", async () => {
  const restoreEnvironment = withEnvironment({
    ANTHROPIC_API_KEY: "sk-ant-test",
    ANTHROPIC_EFFORT: "high",
  });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  const effortOnTheWire = async (route: "coach" | "taskDraft" | "syllabus" | "schedule") => {
    await callClaudeStructured({ ...callOptions, route });
    const config = fetchStub.calls.at(-1)?.body.output_config as { effort: string };
    return config.effort;
  };
  try {
    assert.equal(await effortOnTheWire("schedule"), "high");
    assert.equal(await effortOnTheWire("taskDraft"), "low");
    assert.equal(await effortOnTheWire("syllabus"), "medium");
    assert.equal(await effortOnTheWire("coach"), "low");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("sends an explicit effort and adaptive thinking whatever the model", async () => {
  for (const model of ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]) {
    const restoreEnvironment = withEnvironment({
      ...claudeEnvironment,
      ANTHROPIC_MODEL: model,
    });
    const fetchStub = stubFetch(() => claudeReply({ ok: true }));
    try {
      await callClaudeStructured(callOptions);
      const [call] = fetchStub.calls;
      assert.equal(call.body.model, model);
      assert.deepEqual(call.body.thinking, { type: "adaptive" }, model);
      assert.deepEqual(call.body.output_config, {
        effort: "medium",
        format: { type: "json_schema", schema },
      }, model);
    } finally {
      fetchStub.restore();
      restoreEnvironment();
    }
  }
});

test("never asks Claude to turn thinking off: the disabled level is sent as low effort", async () => {
  const restoreEnvironment = withEnvironment({ ...claudeEnvironment, ANTHROPIC_EFFORT: "disabled" });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured(callOptions);
    const [call] = fetchStub.calls;
    assert.deepEqual(call.body.thinking, { type: "adaptive" });
    assert.deepEqual(call.body.output_config, {
      effort: "low",
      format: { type: "json_schema", schema },
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the adapter leaves room for thinking: a small output limit is raised, a large one is kept", async () => {
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  const request = {
    apiKey: "sk-ant-test",
    model: "claude-opus-5-5",
    effort: "low",
    system: "Return the requested fixture.",
    payload: {},
    schema,
    timeoutMs: 5_000,
  } as const;
  try {
    await callClaudeMessages({ ...request, maxTokens: 400 });
    await callClaudeMessages({ ...request, maxTokens: 10_000 });
    assert.equal(fetchStub.calls[0].body.max_tokens, 2_000);
    assert.equal(fetchStub.calls[1].body.max_tokens, 10_000);
  } finally {
    fetchStub.restore();
  }
});

test("asks for the server-side refusal fallback on every Claude request", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured(callOptions);
    const [call] = fetchStub.calls;
    assert.equal(call.body.fallbacks, "default");
    assert.equal(call.headers.get("anthropic-beta"), "server-side-fallback-2026-07-01");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("reads the answer of the model that took over after a refusal fallback", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const switched = { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" } };
  const contents = [
    [switched, { type: "text", text: "{\"ok\":true}" }],
    [{ type: "text", text: "{\"ok\":fal" }, switched, { type: "thinking", thinking: "" }, {
      type: "text",
      text: "{\"ok\":true}",
    }],
  ];
  try {
    for (const content of contents) {
      const fetchStub = stubFetch(() =>
        claudeReply({}, { model: "claude-opus-4-8", content })
      );
      try {
        assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
        assert.equal(fetchStub.calls.length, 1);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("a refusal raises its own error with the category, and is not tried again", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const cases = [
    {
      stopDetails: { type: "refusal", category: "cyber", explanation: "private explanation text" },
      category: "cyber",
    },
    { stopDetails: null, category: null },
  ];
  try {
    for (const { stopDetails, category } of cases) {
      const fetchStub = stubFetch(() =>
        claudeReply({ ok: true }, { stop_reason: "refusal", stop_details: stopDetails, content: [] })
      );
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeRefusalError);
        assert.ok(error instanceof ClaudeOutputError);
        assert.equal(error instanceof ClaudeTruncatedError, false);
        assert.equal(error.name, "ClaudeRefusalError");
        assert.equal(error.category, category);
        assert.match(error.message, /declined/);
        assert.doesNotMatch(error.message, /private explanation/);
        assert.equal(fetchStub.calls.length, 1);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("a truncated answer is asked for once more with double the output limit", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch((_call, index) =>
    index === 0
      ? claudeReply("{\"ok\":", { stop_reason: "max_tokens" })
      : claudeReply({ ok: true })
  );
  try {
    const repeatedPayload = { week: "the same for a whole chat" };
    assert.deepEqual(await callClaudeStructured({ ...callOptions, repeatedPayload }), { ok: true });
    assert.equal(fetchStub.calls.length, 2);
    const [first, second] = fetchStub.calls;
    assert.equal(first.body.max_tokens, CLAUDE_ROUTE_SETTINGS.schedule.maxTokens);
    assert.equal(second.body.max_tokens, 2 * CLAUDE_ROUTE_SETTINGS.schedule.maxTokens);
    // Nothing else about the request changes.
    assert.deepEqual({ ...second.body, max_tokens: 0 }, { ...first.body, max_tokens: 0 });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("an answer that is still truncated after the larger retry raises its own error", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply("{\"ok\":", { stop_reason: "max_tokens" }));
  try {
    const error = await rejection(() => callClaudeStructured(callOptions));
    assert.ok(error instanceof ClaudeTruncatedError);
    assert.ok(error instanceof ClaudeOutputError);
    assert.equal(error instanceof ClaudeRefusalError, false);
    assert.equal(error.name, "ClaudeTruncatedError");
    assert.match(error.message, /cut off/);
    assert.doesNotMatch(error.message, /declined/);
    assert.equal(fetchStub.calls.length, 2, "one retry, never a third request");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a refusal on the larger retry is reported as a refusal", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch((_call, index) =>
    index === 0
      ? claudeReply("{\"ok\":", { stop_reason: "max_tokens" })
      : claudeReply({}, { stop_reason: "refusal", stop_details: null, content: [] })
  );
  try {
    const error = await rejection(() => callClaudeStructured(callOptions));
    assert.ok(error instanceof ClaudeRefusalError);
    assert.equal(fetchStub.calls.length, 2);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a truncated answer is not retried when less time is left than the first attempt took", async () => {
  const fetchStub = stubFetch(async () => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return claudeReply("{\"ok\":", { stop_reason: "max_tokens" });
  });
  try {
    const error = await rejection(() =>
      callClaudeMessages({
        apiKey: "sk-ant-test",
        model: "claude-opus-5-5",
        effort: "low",
        system: "Return the requested fixture.",
        payload: {},
        schema,
        maxTokens: 4_000,
        timeoutMs: 500,
      })
    );
    assert.ok(error instanceof ClaudeTruncatedError);
    assert.equal(fetchStub.calls.length, 1);
  } finally {
    fetchStub.restore();
  }
});

test("the retry after a truncated answer only gets the time that is left", async () => {
  // The first attempt uses 200 ms of a 600 ms budget. The retry never answers,
  // so it must be cut off at about 600 ms in all, not 200 ms plus a fresh 600.
  const startedAt = Date.now();
  const fetchStub = stubFetch(async (call, index) => {
    if (index > 0) return neverAnswers(call);
    await new Promise((resolve) => setTimeout(resolve, 200));
    return claudeReply("{\"ok\":", { stop_reason: "max_tokens" });
  });
  try {
    const error = await rejection(() =>
      callClaudeMessages({
        apiKey: "sk-ant-test",
        model: "claude-opus-5-5",
        effort: "low",
        system: "Return the requested fixture.",
        payload: {},
        schema,
        maxTokens: 4_000,
        timeoutMs: 600,
      })
    );
    assert.ok(error instanceof ClaudeServiceError);
    assert.match(error.message, /timed out/);
    assert.equal(fetchStub.calls.length, 2);
    assert.ok(Date.now() - startedAt < 700, "both attempts fit in one time budget");
  } finally {
    fetchStub.restore();
  }
});

test("any other early stop is a plain output error and is not retried", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  try {
    for (const stopReason of ["pause_turn", "model_context_window_exceeded", null]) {
      const fetchStub = stubFetch(() => claudeReply({ ok: true }, { stop_reason: stopReason }));
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeOutputError);
        assert.equal(error instanceof ClaudeRefusalError, false);
        assert.equal(error instanceof ClaudeTruncatedError, false);
        assert.match(error.message, new RegExp(stopReason ?? "unknown stop reason"));
        assert.equal(fetchStub.calls.length, 1);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("rejects a Claude reply that holds no usable structured output", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const replies: Array<[RegExp, () => Response]> = [
    [/no structured output/, () => claudeReply({ ok: true }, { content: [] })],
    [/invalid structured output/, () => claudeReply("not json at all")],
    [/unreadable response/, () => new Response("<html>gateway</html>", { status: 200 })],
    [/unreadable response/, () =>
      new Response("{not json", {
        status: 200,
        headers: { "content-type": "application/json" },
      })],
  ];
  try {
    for (const [expectedMessage, reply] of replies) {
      const label = String(expectedMessage);
      const fetchStub = stubFetch(reply);
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeOutputError, label);
        assert.match(error.message, expectedMessage);
        assert.equal(fetchStub.calls.length, 1, label);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("maps Claude HTTP errors to a service error with status, code and retry advice", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const cases: Array<[number, string, boolean]> = [
    [400, "invalid_request_error", false],
    [401, "authentication_error", false],
    [403, "permission_error", false],
    [408, "timeout_error", true],
    [409, "conflict_error", true],
    [429, "rate_limit_error", true],
    [500, "api_error", true],
    [529, "overloaded_error", true],
  ];
  try {
    for (const [status, type, retryable] of cases) {
      const fetchStub = stubFetch(() => claudeError(status, type, `provider said ${status}`));
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeServiceError, `status ${status}`);
        assert.equal(error.status, status);
        assert.equal(error.providerCode, type);
        assert.equal(error.retryable, retryable, `status ${status}`);
        assert.equal(error.message, `provider said ${status}`);
        assert.equal(fetchStub.calls.length, 1, `status ${status} is not retried here`);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("keeps a generic message when a Claude error body is not JSON", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => new Response("Bad gateway", { status: 502 }));
  try {
    const error = await rejection(() => callClaudeStructured(callOptions));
    assert.ok(error instanceof ClaudeServiceError);
    assert.equal(error.status, 502);
    assert.equal(error.providerCode, undefined);
    assert.equal(error.retryable, true);
    assert.equal(error.message, "Claude request failed");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("turns a request that outlives its timeout into a retryable service error", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(neverAnswers);
  try {
    const error = await rejection(() =>
      callClaudeStructured({ ...callOptions, timeoutMs: 20 })
    );
    assert.ok(error instanceof ClaudeServiceError);
    assert.equal(error.retryable, true);
    assert.equal(error.status, undefined);
    assert.match(error.message, /timed out/);
    assert.equal(fetchStub.calls[0].signal?.aborted, true);
    assert.equal(fetchStub.calls.length, 1, "a timeout is not retried here");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("turns a network failure into a retryable service error", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => {
    throw new TypeError("fetch failed");
  });
  try {
    const error = await rejection(() => callClaudeStructured(callOptions));
    assert.ok(error instanceof ClaudeServiceError);
    assert.equal(error.retryable, true);
    assert.match(error.message, /could not be reached/);
    assert.equal(fetchStub.calls.length, 1, "a network failure is not retried here");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("ignores SDK environment settings that could redirect or log the request", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const sdkSettings = {
    ANTHROPIC_BASE_URL: "https://elsewhere.example",
    ANTHROPIC_LOG: "debug",
  };
  const previous = Object.entries(sdkSettings).map(
    ([key]) => [key, process.env[key]] as const,
  );
  Object.assign(process.env, sdkSettings);
  const logged: string[] = [];
  const consoleMethods = ["debug", "info", "log", "warn"] as const;
  const originals = consoleMethods.map((method) => console[method]);
  consoleMethods.forEach((method) => {
    console[method] = (...parts: unknown[]) => {
      logged.push(parts.map(String).join(" "));
    };
  });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(fetchStub.calls[0].url, "https://api.anthropic.com/v1/messages");
    assert.doesNotMatch(logged.join("\n"), /Return the requested fixture/);
  } finally {
    fetchStub.restore();
    consoleMethods.forEach((method, index) => {
      console[method] = originals[index];
    });
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    restoreEnvironment();
  }
});

test("treats the placeholder keys from .env.example as not configured", async () => {
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    const restorePlaceholders = withEnvironment({
      OPENROUTER_API_KEY: "replace_with_your_openrouter_key",
      ANTHROPIC_API_KEY: "replace_with_your_key",
    });
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeUnavailableError);
      assert.equal(fetchStub.calls.length, 0);
    } finally {
      restorePlaceholders();
    }

    const restoreOneRealKey = withEnvironment({
      OPENROUTER_API_KEY: "replace_with_your_openrouter_key",
      ANTHROPIC_API_KEY: "sk-ant-test",
    });
    try {
      await callClaudeStructured(callOptions);
      assert.equal(fetchStub.calls.length, 1);
      assert.equal(fetchStub.calls[0].url, "https://api.anthropic.com/v1/messages");
    } finally {
      restoreOneRealKey();
    }

    const restoreSelectedPlaceholder = withEnvironment({
      AI_PROVIDER: "openrouter",
      OPENROUTER_API_KEY: "replace_with_your_openrouter_key",
      ANTHROPIC_API_KEY: "sk-ant-test",
    });
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeUnavailableError);
      // Still the one call from the case above: the Claude key was not used instead.
      assert.equal(fetchStub.calls.length, 1);
    } finally {
      restoreSelectedPlaceholder();
    }
  } finally {
    fetchStub.restore();
  }
});

test("rejects an OpenRouter reply that stopped early and joins text parts", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  try {
    const truncated = stubFetch(() =>
      Response.json({
        choices: [{ finish_reason: "length", message: { content: "{\"ok\":" } }],
      })
    );
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeTruncatedError);
      assert.equal(truncated.calls.length, 1, "OpenRouter gets no larger retry");
    } finally {
      truncated.restore();
    }

    const parts = stubFetch(() =>
      Response.json({
        choices: [{
          finish_reason: "stop",
          message: {
            content: [
              { type: "text", text: "{\"ok\":" },
              { type: "text", text: "true}" },
            ],
          },
        }],
      })
    );
    try {
      assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    } finally {
      parts.restore();
    }
  } finally {
    restoreEnvironment();
  }
});

test("reports an error that OpenRouter sends with the status 200 as a failure of the service", async () => {
  const restoreEnvironment = withEnvironment({ AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-test" });
  const log = captureUsageLog();
  const cases = [
    [{ error: { code: 502, message: "The model is down" } }, 502, true, "502"],
    [{ choices: [{ finish_reason: "error", error: { code: 400, message: "Bad input" } }] }, 400, false, "400"],
    // Without a status in it, trying again is all that can be said.
    [{ error: { code: "server_error", message: "Something broke" } }, undefined, true, "server_error"],
  ] as const;
  try {
    for (const [reply, status, retryable, providerCode] of cases) {
      const fetchStub = stubFetch(() => Response.json(reply));
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeServiceError);
        assert.deepEqual(
          [error.status, error.retryable, error.providerCode],
          [status, retryable, providerCode],
        );
      } finally {
        fetchStub.restore();
      }
    }
    assert.deepEqual(
      log.records().map(({ error, status }) => [error, status]),
      [["ClaudeServiceError", 502], ["ClaudeServiceError", 400], ["ClaudeServiceError", null]],
    );
  } finally {
    log.restore();
    restoreEnvironment();
  }
});

test("names LoadLens to OpenRouter in characters that a header can hold", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
    OPENROUTER_APP_NAME: "LoadLens 学习 planner",
    OPENROUTER_SITE_URL: "https://planner.example/“home”",
  });
  const fetchStub = stubFetch(openRouterReply);
  try {
    await callClaudeStructured(callOptions);
    const { headers } = fetchStub.calls[0];
    assert.equal(headers.get("x-openrouter-title"), "LoadLens  planner");
    assert.equal(headers.get("http-referer"), "https://planner.example/home");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("sends OpenRouter no reasoning budget when effort is disabled", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
    OPENROUTER_EFFORT: "disabled",
  });
  const fetchStub = stubFetch(() =>
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: "{\"ok\":true}" } }],
    })
  );
  try {
    await callClaudeStructured(callOptions);
    const [call] = fetchStub.calls;
    assert.equal(call.body.model, "google/gemini-3.7-flash");
    assert.equal(call.body.max_tokens, 400);
    assert.deepEqual(call.body.reasoning, { effort: "none", exclude: true });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

const openRouterReply = () =>
  Response.json({
    choices: [{ finish_reason: "stop", message: { content: "{\"ok\":true}" } }],
  });

test("with both keys set, AI_PROVIDER alone decides where the request goes", async () => {
  const bothKeys = { ANTHROPIC_API_KEY: "sk-ant-test", OPENROUTER_API_KEY: "sk-or-test" };
  const cases = [
    { setting: {}, url: "https://api.anthropic.com/v1/messages", key: "sk-ant-test" },
    {
      setting: { AI_PROVIDER: "claude" },
      url: "https://api.anthropic.com/v1/messages",
      key: "sk-ant-test",
    },
    {
      setting: { AI_PROVIDER: "openrouter" },
      url: "https://openrouter.ai/api/v1/chat/completions",
      key: "sk-or-test",
    },
  ];
  for (const { setting, url, key } of cases) {
    const restoreEnvironment = withEnvironment({ ...bothKeys, ...setting });
    const fetchStub = stubFetch((call) =>
      call.url.includes("openrouter") ? openRouterReply() : claudeReply({ ok: true })
    );
    try {
      assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
      assert.equal(fetchStub.calls.length, 1);
      assert.equal(fetchStub.calls[0].url, url);
      // Each provider only ever receives its own key.
      assert.equal(fetchStub.calls[0].headers.get("authorization"), `Bearer ${key}`);
    } finally {
      fetchStub.restore();
      restoreEnvironment();
    }
  }
});

test("a key for the provider that is not selected is never used", async () => {
  const cases = [
    { OPENROUTER_API_KEY: "sk-or-test" },
    { AI_PROVIDER: "claude", OPENROUTER_API_KEY: "sk-or-test" },
    { AI_PROVIDER: "openrouter", ANTHROPIC_API_KEY: "sk-ant-test" },
  ];
  for (const environment of cases) {
    const restoreEnvironment = withEnvironment(environment);
    const fetchStub = stubFetch((call) =>
      call.url.includes("openrouter") ? openRouterReply() : claudeReply({ ok: true })
    );
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeUnavailableError, JSON.stringify(Object.keys(environment)));
      assert.equal(fetchStub.calls.length, 0);
    } finally {
      fetchStub.restore();
      restoreEnvironment();
    }
  }
});

test("an unknown AI_PROVIDER makes no call, even with both keys set", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "gemini",
    ANTHROPIC_API_KEY: "sk-ant-test",
    OPENROUTER_API_KEY: "sk-or-test",
  });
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

const USAGE_LINE_KEYS = [
  "attempt",
  "cacheWriteInputTokens",
  "cachedInputTokens",
  "effort",
  "error",
  "event",
  "inputTokens",
  "latencyMs",
  "model",
  "outputTokens",
  "provider",
  "retry",
  "route",
  "servedModel",
  "status",
  "stopReason",
];

test("logs one usage line for a Claude call, with the agreed fields", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() =>
    claudeReply({ ok: true }, {
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 120,
        output_tokens: 45,
        cache_read_input_tokens: 80,
        cache_creation_input_tokens: 30,
      },
    })
  );
  const log = captureUsageLog();
  try {
    await callClaudeStructured(callOptions);
    assert.equal(log.lines.length, 1);
    assert.doesNotMatch(log.lines[0], /\n/);
    const [record] = log.records();
    assert.deepEqual(Object.keys(record).sort(), USAGE_LINE_KEYS);
    const { latencyMs, ...rest } = record;
    assert.ok(Number.isInteger(latencyMs) && (latencyMs as number) >= 0);
    assert.deepEqual(rest, {
      event: "ai_call",
      route: "schedule",
      provider: "claude",
      model: "claude-opus-5-5",
      servedModel: "claude-opus-5-5",
      effort: "medium",
      attempt: 1,
      retry: 0,
      inputTokens: 120,
      outputTokens: 45,
      cachedInputTokens: 80,
      cacheWriteInputTokens: 30,
      stopReason: "end_turn",
      status: null,
      error: null,
    });
  } finally {
    log.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the usage line holds no prompt text, student text, schema or key", async () => {
  const restoreEnvironment = withEnvironment({
    ...claudeEnvironment,
    ANTHROPIC_API_KEY: "sk-ant-SECRETKEY",
  });
  const fetchStub = stubFetch(() => claudeReply({ ok: true, echoed: "ANSWER-MARKER" }));
  const log = captureUsageLog();
  try {
    await callClaudeStructured({
      ...callOptions,
      system: "SYSTEM-MARKER instructions",
      payload: { studentText: "STUDENT-MARKER wants help" },
      schema: { ...schema, title: "SCHEMA-MARKER" },
    });
    assert.equal(log.lines.length, 1);
    assert.doesNotMatch(
      log.lines[0],
      /SYSTEM-MARKER|STUDENT-MARKER|SCHEMA-MARKER|ANSWER-MARKER|SECRETKEY|sk-ant/,
    );
  } finally {
    log.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the route's attempt number and the truncation retry both show in the usage lines", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch((_call, index) =>
    index === 0
      ? claudeReply("{", { stop_reason: "max_tokens", usage: { input_tokens: 10, output_tokens: 16_000 } })
      : claudeReply({ ok: true })
  );
  const log = captureUsageLog();
  try {
    await callClaudeStructured({ ...callOptions, attempt: 3 });
    const records = log.records();
    assert.deepEqual(
      records.map(({ attempt, retry, stopReason, outputTokens }) => ({
        attempt,
        retry,
        stopReason,
        outputTokens,
      })),
      [
        { attempt: 3, retry: 0, stopReason: "max_tokens", outputTokens: 16_000 },
        { attempt: 3, retry: 1, stopReason: "end_turn", outputTokens: 5 },
      ],
    );
  } finally {
    log.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a failed Claude request still logs a usage line, with the status and no tokens", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const failures: Array<[() => Response | Promise<Response>, number | null]> = [
    [() => claudeError(529, "overloaded_error", "PROVIDER-DETAIL"), 529],
    [() => Promise.reject(new TypeError("fetch failed")), null],
  ];
  try {
    for (const [reply, status] of failures) {
      const fetchStub = stubFetch(reply);
      const log = captureUsageLog();
      try {
        await rejection(() => callClaudeStructured(callOptions));
        assert.equal(log.lines.length, 1);
        assert.doesNotMatch(log.lines[0], /PROVIDER-DETAIL/);
        const [record] = log.records();
        assert.deepEqual(Object.keys(record).sort(), USAGE_LINE_KEYS);
        assert.equal(record.status, status);
        assert.equal(record.error, "ClaudeServiceError");
        assert.equal(record.stopReason, null);
        assert.equal(record.servedModel, null);
        assert.equal(record.inputTokens, null);
        assert.equal(record.outputTokens, null);
        assert.equal(record.cachedInputTokens, null);
    assert.equal(record.cacheWriteInputTokens, null);
      } finally {
        log.restore();
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("a refusal and a fallback model both show in the usage line", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const log = captureUsageLog();
  try {
    const refused = stubFetch(() =>
      claudeReply({}, {
        model: "claude-opus-5-5",
        stop_reason: "refusal",
        stop_details: { type: "refusal", category: "cyber", explanation: "PRIVATE-EXPLANATION" },
        content: [],
      })
    );
    try {
      await rejection(() => callClaudeStructured(callOptions));
    } finally {
      refused.restore();
    }
    const served = stubFetch(() =>
      claudeReply({ ok: true }, {
        model: "claude-opus-4-8",
        content: [
          { type: "fallback", from: { model: "claude-opus-5-5" }, to: { model: "claude-opus-4-8" } },
          { type: "text", text: "{\"ok\":true}" },
        ],
      })
    );
    try {
      await callClaudeStructured(callOptions);
    } finally {
      served.restore();
    }
    const [refusal, fallback] = log.records();
    assert.equal(refusal.stopReason, "refusal");
    assert.equal(refusal.error, null);
    assert.doesNotMatch(log.lines[0], /PRIVATE-EXPLANATION/);
    assert.equal(fallback.model, "claude-opus-5-5");
    assert.equal(fallback.servedModel, "claude-opus-4-8");
  } finally {
    log.restore();
    restoreEnvironment();
  }
});

test("logs one usage line for an OpenRouter call, answered or failed", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-SECRETKEY",
    OPENROUTER_EFFORT: "medium",
  });
  const log = captureUsageLog();
  try {
    const answered = stubFetch(() =>
      Response.json({
        model: "google/gemini-3.7-flash-001",
        choices: [{ finish_reason: "stop", message: { content: "{\"ok\":true}" } }],
        usage: {
          prompt_tokens: 200,
          completion_tokens: 30,
          total_tokens: 230,
          prompt_tokens_details: { cached_tokens: 150 },
        },
      })
    );
    try {
      await callClaudeStructured({ ...callOptions, attempt: 2 });
    } finally {
      answered.restore();
    }
    const failed = stubFetch(() =>
      Response.json({ error: { code: 402, message: "PROVIDER-DETAIL" } }, { status: 402 })
    );
    try {
      await rejection(() => callClaudeStructured(callOptions));
    } finally {
      failed.restore();
    }

    assert.equal(log.lines.length, 2);
    assert.doesNotMatch(log.lines.join("\n"), /SECRETKEY|PROVIDER-DETAIL|Return the requested fixture/);
    const [ok, error] = log.records();
    assert.deepEqual(Object.keys(ok).sort(), USAGE_LINE_KEYS);
    assert.deepEqual(Object.keys(error).sort(), USAGE_LINE_KEYS);
    const { latencyMs, ...rest } = ok;
    assert.ok(Number.isInteger(latencyMs) && (latencyMs as number) >= 0);
    assert.deepEqual(rest, {
      event: "ai_call",
      route: "schedule",
      provider: "openrouter",
      model: "google/gemini-3.7-flash",
      servedModel: "google/gemini-3.7-flash-001",
      effort: "medium",
      attempt: 2,
      retry: 0,
      inputTokens: 200,
      outputTokens: 30,
      cachedInputTokens: 150,
      cacheWriteInputTokens: null,
      stopReason: "stop",
      status: null,
      error: null,
    });
    assert.equal(error.status, 402);
    assert.equal(error.error, "ClaudeServiceError");
    assert.equal(error.inputTokens, null);
    assert.equal(error.attempt, 1);
  } finally {
    log.restore();
    restoreEnvironment();
  }
});

test("no usage line is written when no model call is made", async () => {
  const restoreEnvironment = withEnvironment({});
  const log = captureUsageLog();
  try {
    await rejection(() => callClaudeStructured(callOptions));
    assert.equal(log.lines.length, 0);
  } finally {
    log.restore();
    restoreEnvironment();
  }
});

test("a failure while writing the usage line never fails the call", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  const originalLog = console.log;
  console.log = () => {
    throw new Error("log sink is down");
  };
  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
  } finally {
    console.log = originalLog;
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the usage line names the error class when no readable reply arrived", async () => {
  const unreadable = () =>
    new Response("{not json", { status: 200, headers: { "content-type": "application/json" } });
  const cases: Array<{
    label: string;
    environment: Parameters<typeof withEnvironment>[0];
    reply: () => Response | Promise<Response>;
    error: string;
  }> = [
    {
      label: "Claude, unreadable 200",
      environment: claudeEnvironment,
      reply: unreadable,
      error: "ClaudeOutputError",
    },
    {
      label: "OpenRouter, unreadable 200",
      environment: { AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-test" },
      reply: unreadable,
      error: "ClaudeOutputError",
    },
    {
      label: "OpenRouter, unreachable",
      environment: { AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-test" },
      reply: () => Promise.reject(new TypeError("fetch failed")),
      error: "ClaudeServiceError",
    },
  ];
  for (const { label, environment, reply, error } of cases) {
    const restoreEnvironment = withEnvironment(environment);
    const fetchStub = stubFetch(reply);
    const log = captureUsageLog();
    try {
      await rejection(() => callClaudeStructured(callOptions));
      assert.equal(log.lines.length, 1, label);
      const [record] = log.records();
      assert.equal(record.error, error, label);
      assert.equal(record.status, null, label);
      assert.equal(record.stopReason, null, label);
    } finally {
      log.restore();
      fetchStub.restore();
      restoreEnvironment();
    }
  }
});

test("the usage line names a timed-out OpenRouter request", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  const fetchStub = stubFetch(neverAnswers);
  const log = captureUsageLog();
  try {
    const error = await rejection(() => callClaudeStructured({ ...callOptions, timeoutMs: 50 }));
    assert.ok(error instanceof ClaudeServiceError);
    assert.match(error.message, /timed out/);
    const [record] = log.records();
    assert.equal(log.lines.length, 1);
    assert.equal(record.error, "ClaudeServiceError");
    assert.ok((record.latencyMs as number) >= 40);
  } finally {
    log.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("only plain names and whole token counts from a reply reach the usage line", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() =>
    claudeReply({ ok: true }, {
      model: "a model name with STUDENT-MARKER text in it",
      usage: { input_tokens: "12", output_tokens: 4.5, cache_read_input_tokens: -1, cache_creation_input_tokens: 2.5 },
    })
  );
  const log = captureUsageLog();
  try {
    await callClaudeStructured(callOptions);
    const [record] = log.records();
    assert.doesNotMatch(log.lines[0], /STUDENT-MARKER/);
    assert.equal(record.servedModel, null);
    assert.equal(record.inputTokens, null);
    assert.equal(record.outputTokens, null);
    assert.equal(record.cachedInputTokens, null);
    assert.equal(record.stopReason, "end_turn");
  } finally {
    log.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});
