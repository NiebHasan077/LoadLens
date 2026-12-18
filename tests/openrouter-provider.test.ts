import assert from "node:assert/strict";
import test from "node:test";
import {
  callClaudeStructured,
  ClaudeServiceError,
  ClaudeUnavailableError,
} from "../lib/server/structured-provider.ts";

const ENV_KEYS = [
  "OPENROUTER_API_KEY",
  "OPENROUTER_MODEL",
  "OPENROUTER_EFFORT",
  "OPENROUTER_SITE_URL",
  "OPENROUTER_APP_NAME",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_EFFORT",
] as const;

function withEnvironment(values: Partial<Record<(typeof ENV_KEYS)[number], string>>) {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  Object.assign(process.env, values);
  return () => {
    for (const key of ENV_KEYS) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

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
  route: "schedule",
} as const;

test("prefers OpenRouter and sends a strict structured-output request", async () => {
  const restoreEnvironment = withEnvironment({
    OPENROUTER_API_KEY: "sk-or-test",
    OPENROUTER_MODEL: "~anthropic/claude-sonnet-latest",
    OPENROUTER_EFFORT: "medium",
    OPENROUTER_SITE_URL: "https://loadlens.example/",
    OPENROUTER_APP_NAME: "LoadLens test",
    ANTHROPIC_API_KEY: "legacy-anthropic-key",
  });
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return Response.json({
      choices: [{
        finish_reason: "stop",
        message: { role: "assistant", content: JSON.stringify({ ok: true }) },
      }],
    });
  };

  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(capturedUrl, "https://openrouter.ai/api/v1/chat/completions");
    const headers = new Headers(capturedInit?.headers);
    assert.equal(headers.get("authorization"), "Bearer sk-or-test");
    assert.equal(headers.get("x-api-key"), null);
    assert.equal(headers.get("http-referer"), "https://loadlens.example/");
    assert.equal(headers.get("x-openrouter-title"), "LoadLens test");
    const body = JSON.parse(String(capturedInit?.body));
    assert.equal(body.model, "~anthropic/claude-sonnet-latest");
    assert.equal(body.max_tokens, 2_400);
    assert.deepEqual(body.reasoning, { effort: "medium", exclude: true });
    assert.equal(body.response_format.type, "json_schema");
    assert.equal(body.response_format.json_schema.strict, true);
    assert.equal(body.provider.require_parameters, true);
    assert.equal(body.provider.data_collection, "deny");
    assert.equal(body.messages[0].role, "system");
    assert.equal(body.messages[1].role, "user");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment();
  }
});

test("uses direct Anthropic only when OpenRouter is not configured", async () => {
  const restoreEnvironment = withEnvironment({
    ANTHROPIC_API_KEY: "sk-ant-test",
    ANTHROPIC_MODEL: "claude-opus-5-5",
    ANTHROPIC_EFFORT: "medium",
  });
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return Response.json({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      stop_sequence: null,
      content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
      usage: { input_tokens: 10, output_tokens: 5 },
    });
  };

  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(capturedUrl, "https://api.anthropic.com/v1/messages");
    const headers = new Headers(capturedInit?.headers);
    assert.equal(headers.get("authorization"), "Bearer sk-ant-test");
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment();
  }
});

test("maps OpenRouter provider errors without exposing or applying output", async () => {
  const restoreEnvironment = withEnvironment({
    OPENROUTER_API_KEY: "sk-or-test",
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({
    error: { code: 402, message: "Insufficient credits" },
  }, { status: 402 });

  try {
    await assert.rejects(
      () => callClaudeStructured(callOptions),
      (error: unknown) => {
        assert.ok(error instanceof ClaudeServiceError);
        assert.equal(error.status, 402);
        assert.equal(error.providerCode, "402");
        assert.equal(error.retryable, false);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
    restoreEnvironment();
  }
});

test("fails closed when neither server-side provider key is configured", async () => {
  const restoreEnvironment = withEnvironment({});
  try {
    await assert.rejects(
      () => callClaudeStructured(callOptions),
      ClaudeUnavailableError,
    );
  } finally {
    restoreEnvironment();
  }
});
