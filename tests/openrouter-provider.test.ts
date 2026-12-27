import assert from "node:assert/strict";
import test from "node:test";
import {
  callClaudeStructured,
  ClaudeServiceError,
  ClaudeUnavailableError,
} from "../lib/server/structured-provider.ts";
import { stubFetch, withEnvironment } from "./helpers/provider-harness.ts";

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

test("sends OpenRouter a strict structured-output request when it is the selected provider", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
    OPENROUTER_MODEL: "~anthropic/claude-sonnet-latest",
    OPENROUTER_EFFORT: "medium",
    OPENROUTER_SITE_URL: "https://loadlens.example/",
    OPENROUTER_APP_NAME: "LoadLens test",
    ANTHROPIC_API_KEY: "legacy-anthropic-key",
  });
  const fetchStub = stubFetch(() => Response.json({
    choices: [{
      finish_reason: "stop",
      message: { role: "assistant", content: JSON.stringify({ ok: true }) },
    }],
  }));

  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(fetchStub.calls.length, 1);
    const [call] = fetchStub.calls;
    assert.equal(call.url, "https://openrouter.ai/api/v1/chat/completions");
    const headers = call.headers;
    assert.equal(headers.get("authorization"), "Bearer sk-or-test");
    assert.equal(headers.get("x-api-key"), null);
    assert.equal(headers.get("http-referer"), "https://loadlens.example/");
    assert.equal(headers.get("x-openrouter-title"), "LoadLens test");
    const body = call.body as {
      model: unknown;
      max_tokens: unknown;
      reasoning: unknown;
      response_format: { type: unknown; json_schema: { strict: unknown } };
      provider: { require_parameters: unknown; data_collection: unknown };
      messages: Array<{ role: unknown }>;
    };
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
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("sends OpenRouter what the next request repeats and the rest as one object, in that order", async () => {
  const restoreEnvironment = withEnvironment({ OPENROUTER_API_KEY: "sk-or-test", AI_PROVIDER: "openrouter" });
  const fetchStub = stubFetch(() => Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ok: true }) } }],
  }));
  try {
    await callClaudeStructured({ ...callOptions, repeatedPayload: { week: "the same for a whole chat" } });
    const [, message] = fetchStub.calls[0].body.messages as Array<{ role: string; content: string }>;
    assert.deepEqual(message, {
      role: "user",
      content: JSON.stringify({ week: "the same for a whole chat", request: "fixture" }),
    });
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("calls Claude by default, even when an OpenRouter key is also present", async () => {
  const restoreEnvironment = withEnvironment({
    OPENROUTER_API_KEY: "sk-or-test",
    ANTHROPIC_API_KEY: "sk-ant-test",
    ANTHROPIC_MODEL: "claude-opus-5-5",
    ANTHROPIC_EFFORT: "medium",
  });
  const fetchStub = stubFetch(() => Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    stop_reason: "end_turn",
    stop_sequence: null,
    content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
    usage: { input_tokens: 10, output_tokens: 5 },
  }));

  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(fetchStub.calls.length, 1);
    assert.equal(fetchStub.calls[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(fetchStub.calls[0].headers.get("authorization"), "Bearer sk-ant-test");
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("maps OpenRouter provider errors without exposing or applying output", async () => {
  const restoreEnvironment = withEnvironment({
    AI_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  const fetchStub = stubFetch(() => Response.json({
    error: { code: 402, message: "Insufficient credits" },
  }, { status: 402 }));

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
    fetchStub.restore();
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
