import assert from "node:assert/strict";
import test from "node:test";
import {
  callClaudeStructured,
  ClaudeOutputError,
  ClaudeServiceError,
  ClaudeUnavailableError,
} from "../lib/server/structured-provider.ts";
import {
  claudeError,
  claudeReply,
  neverAnswers,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// These tests pin down how the provider module behaves today, before the
// Claude gateway is rebuilt. A test marked "known gap" records behaviour that
// a later backlog item changes on purpose.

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
  maxTokens: 400,
} as const;

const claudeEnvironment = {
  ANTHROPIC_API_KEY: "sk-ant-test",
  ANTHROPIC_MODEL: "claude-sonnet-5",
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
    assert.equal(call.headers.get("x-api-key"), "sk-ant-test");
    assert.equal(call.headers.get("anthropic-version"), "2023-06-01");
    assert.equal(call.body.model, "claude-sonnet-5");
    assert.equal(call.body.max_tokens, 400);
    assert.equal(call.body.system, "Return the requested fixture.");
    assert.deepEqual(call.body.messages, [
      { role: "user", content: JSON.stringify({ request: "fixture" }) },
    ]);
    assert.deepEqual(call.body.thinking, { type: "adaptive", display: "omitted" });
    assert.deepEqual(call.body.output_config, {
      effort: "medium",
      format: { type: "json_schema", schema },
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("lets the call's model and effort override the configured ones", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured({ ...callOptions, model: "claude-opus-5", effort: "high" });
    const [call] = fetchStub.calls;
    assert.equal(call.body.model, "claude-opus-5");
    assert.deepEqual(call.body.output_config, {
      effort: "high",
      format: { type: "json_schema", schema },
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("falls back to low effort when the configured effort is not a known level", async () => {
  const restoreEnvironment = withEnvironment({
    ...claudeEnvironment,
    ANTHROPIC_EFFORT: "turbo",
  });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured(callOptions);
    assert.deepEqual(fetchStub.calls[0].body.output_config, {
      effort: "low",
      format: { type: "json_schema", schema },
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("known gap: a model outside the allowlist is sent no effort and no thinking setting", async () => {
  const restoreEnvironment = withEnvironment({
    ...claudeEnvironment,
    ANTHROPIC_MODEL: "claude-opus-5-5",
  });
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured(callOptions);
    const [call] = fetchStub.calls;
    assert.equal(call.body.model, "claude-opus-5-5");
    assert.equal("thinking" in call.body, false);
    assert.deepEqual(call.body.output_config, {
      format: { type: "json_schema", schema },
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("known gap: the disabled effort level asks Claude to turn thinking off", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  const fetchStub = stubFetch(() => claudeReply({ ok: true }));
  try {
    await callClaudeStructured({ ...callOptions, effort: "disabled" });
    const [call] = fetchStub.calls;
    assert.deepEqual(call.body.thinking, { type: "disabled" });
    assert.deepEqual(call.body.output_config, {
      format: { type: "json_schema", schema },
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("known gap: a truncated answer and a refusal raise the same output error", async () => {
  const restoreEnvironment = withEnvironment(claudeEnvironment);
  try {
    for (const stopReason of ["max_tokens", "refusal"]) {
      const fetchStub = stubFetch(() =>
        claudeReply({ ok: true }, { stop_reason: stopReason })
      );
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeOutputError);
        assert.match(error.message, new RegExp(stopReason));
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
  const replies: Array<[string, () => Response]> = [
    ["no text block", () => claudeReply({ ok: true }, { content: [] })],
    ["text that is not JSON", () => claudeReply("not json at all")],
    ["a body that is not JSON", () => new Response("<html>gateway</html>", { status: 200 })],
  ];
  try {
    for (const [label, reply] of replies) {
      const fetchStub = stubFetch(reply);
      try {
        const error = await rejection(() => callClaudeStructured(callOptions));
        assert.ok(error instanceof ClaudeOutputError, label);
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
  } finally {
    fetchStub.restore();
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
  } finally {
    fetchStub.restore();
  }
});

test("rejects an OpenRouter reply that stopped early and joins text parts", async () => {
  const restoreEnvironment = withEnvironment({ OPENROUTER_API_KEY: "sk-or-test" });
  try {
    const truncated = stubFetch(() =>
      Response.json({
        choices: [{ finish_reason: "length", message: { content: "{\"ok\":" } }],
      })
    );
    try {
      const error = await rejection(() => callClaudeStructured(callOptions));
      assert.ok(error instanceof ClaudeOutputError);
      assert.match(error.message, /length/);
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

test("sends OpenRouter no reasoning budget when effort is disabled", async () => {
  const restoreEnvironment = withEnvironment({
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
