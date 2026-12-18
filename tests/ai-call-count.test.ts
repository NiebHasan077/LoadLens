import assert from "node:assert/strict";
import test from "node:test";
import { ClaudeServiceError } from "../lib/server/ai-errors.ts";
import {
  CLAUDE_MAX_REQUESTS_PER_CALL,
  CLAUDE_SDK_RETRIES,
} from "../lib/server/claude-adapter.ts";
import { SCHEDULE_MAX_ATTEMPTS } from "../lib/server/schedule-attempts.ts";
import {
  callClaudeStructured,
  MAX_PROVIDER_REQUESTS_PER_CALL,
} from "../lib/server/structured-provider.ts";
import {
  type CapturedCall,
  claudeError,
  claudeReply,
  neverAnswers,
  openRouterReply,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// How many requests one call can send to a model provider. The SDK's own
// retries are off on purpose, so the only repeats are the ones LoadLens
// starts itself, and each of those is counted here.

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
  route: "coach",
} as const;

const isOpenRouter = (call: CapturedCall) => call.url.includes("openrouter");

test("the SDK sends a failed request once and leaves any retry to LoadLens", async () => {
  assert.equal(CLAUDE_SDK_RETRIES, 0);
  const failures: Array<[string, (call: CapturedCall) => Response | Promise<Response>]> = [
    ["408", () => claudeError(408, "timeout_error", "Request timed out")],
    ["409", () => claudeError(409, "invalid_request_error", "Conflict")],
    ["429", () => claudeError(429, "rate_limit_error", "Slow down")],
    ["500", () => claudeError(500, "api_error", "Internal error")],
    ["503", () => claudeError(503, "api_error", "Unavailable")],
    ["529", () => claudeError(529, "overloaded_error", "Overloaded")],
    ["network failure", () => {
      throw new TypeError("fetch failed");
    }],
    ["time limit", neverAnswers],
  ];
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  try {
    for (const [label, responder] of failures) {
      const fetchStub = stubFetch(responder);
      try {
        await assert.rejects(
          callClaudeStructured({ ...callOptions, timeoutMs: 150 }),
          ClaudeServiceError,
          label,
        );
        assert.equal(fetchStub.calls.length, 1, label);
        assert.equal(fetchStub.calls[0].headers.get("x-stainless-retry-count"), "0", label);
      } finally {
        fetchStub.restore();
      }
    }
  } finally {
    restoreEnvironment();
  }
});

test("without a fallback one call sends at most two requests", async () => {
  // The one repeat is the larger request after a truncated answer.
  assert.equal(CLAUDE_MAX_REQUESTS_PER_CALL, 2);
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch((_call, index) =>
    index === 0
      ? claudeReply({ ok: true }, { stop_reason: "max_tokens" })
      : claudeError(429, "rate_limit_error", "Slow down")
  );
  try {
    await assert.rejects(callClaudeStructured(callOptions), ClaudeServiceError);
    assert.equal(fetchStub.calls.length, CLAUDE_MAX_REQUESTS_PER_CALL);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("with a fallback one call sends at most three requests", async () => {
  // Truncated, asked again, rate limited, then answered by the fallback.
  assert.equal(MAX_PROVIDER_REQUESTS_PER_CALL, CLAUDE_MAX_REQUESTS_PER_CALL + 1);
  const restoreEnvironment = withEnvironment({
    ANTHROPIC_API_KEY: "sk-ant-test",
    AI_FALLBACK_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  let claudeCalls = 0;
  const fetchStub = stubFetch((call) => {
    if (isOpenRouter(call)) return openRouterReply({ ok: true });
    claudeCalls += 1;
    return claudeCalls === 1
      ? claudeReply({ ok: true }, { stop_reason: "max_tokens" })
      : claudeError(429, "rate_limit_error", "Slow down");
  });
  try {
    assert.deepEqual(await callClaudeStructured(callOptions), { ok: true });
    assert.equal(fetchStub.calls.length, MAX_PROVIDER_REQUESTS_PER_CALL);
    assert.deepEqual(fetchStub.calls.map(isOpenRouter), [false, false, true]);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a schedule request has three attempts, so its ceiling is nine provider requests", () => {
  assert.equal(SCHEDULE_MAX_ATTEMPTS, 3);
  assert.equal(SCHEDULE_MAX_ATTEMPTS * MAX_PROVIDER_REQUESTS_PER_CALL, 9);
});
