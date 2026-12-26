import assert from "node:assert/strict";
import test from "node:test";
import {
  ClaudeCancelledError,
  ClaudeServiceError,
} from "../lib/server/ai-errors.ts";
import { generateValidatedSchedule } from "../lib/server/schedule-attempts.ts";
import { callClaudeStructured } from "../lib/server/structured-provider.ts";
import {
  captureUsageLog,
  type CapturedCall,
  claudeReply,
  neverAnswers,
  openRouterReply,
  stubFetch,
  withEnvironment,
} from "./helpers/provider-harness.ts";

// When the student's browser gives up or goes away, the request's signal
// aborts. These tests pin down that the model call stops with it and that
// nothing is sent afterwards.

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

const environments = {
  claude: { ANTHROPIC_API_KEY: "sk-ant-test" },
  openrouter: { AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-test" },
} as const;

async function rejection(work: () => Promise<unknown>) {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the call to fail");
}

function abortAfter(ms: number) {
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

for (const provider of ["claude", "openrouter"] as const) {
  test(`${provider}: cancelling the request stops the model call`, async () => {
    const restoreEnvironment = withEnvironment(environments[provider]);
    const fetchStub = stubFetch(neverAnswers);
    const usageLog = captureUsageLog();
    try {
      const startedAt = Date.now();
      const error = await rejection(() =>
        callClaudeStructured({ ...callOptions, timeoutMs: 10_000, signal: abortAfter(100) })
      );
      assert.ok(error instanceof ClaudeCancelledError);
      assert.ok(Date.now() - startedAt < 2_000);
      assert.equal(fetchStub.calls.length, 1);
      assert.equal(fetchStub.calls[0].signal?.aborted, true);
      const [record] = usageLog.records();
      assert.equal(record.error, "ClaudeCancelledError");
    } finally {
      usageLog.restore();
      fetchStub.restore();
      restoreEnvironment();
    }
  });

  test(`${provider}: a request that is already cancelled sends nothing`, async () => {
    const restoreEnvironment = withEnvironment(environments[provider]);
    const fetchStub = stubFetch(() => claudeReply({ ok: true }));
    try {
      const error = await rejection(() =>
        callClaudeStructured({ ...callOptions, signal: AbortSignal.abort() })
      );
      assert.ok(error instanceof ClaudeCancelledError);
      assert.equal(fetchStub.calls.length, 0);
    } finally {
      fetchStub.restore();
      restoreEnvironment();
    }
  });

  test(`${provider}: a time limit is still reported as a timeout, not as a cancel`, async () => {
    const restoreEnvironment = withEnvironment(environments[provider]);
    const fetchStub = stubFetch(neverAnswers);
    try {
      const error = await rejection(() =>
        callClaudeStructured({
          ...callOptions,
          timeoutMs: 100,
          signal: new AbortController().signal,
        })
      );
      assert.ok(error instanceof ClaudeServiceError);
      assert.equal(error.timedOut, true);
    } finally {
      fetchStub.restore();
      restoreEnvironment();
    }
  });
}

test("a cancelled request is never handed to the fallback provider", async () => {
  const restoreEnvironment = withEnvironment({
    ANTHROPIC_API_KEY: "sk-ant-test",
    AI_FALLBACK_PROVIDER: "openrouter",
    OPENROUTER_API_KEY: "sk-or-test",
  });
  const fetchStub = stubFetch((call: CapturedCall) =>
    call.url.includes("openrouter") ? openRouterReply({ ok: true }) : neverAnswers(call)
  );
  try {
    const error = await rejection(() =>
      callClaudeStructured({ ...callOptions, timeoutMs: 10_000, signal: abortAfter(100) })
    );
    assert.ok(error instanceof ClaudeCancelledError);
    assert.equal(fetchStub.calls.length, 1);
    assert.ok(fetchStub.calls[0].url.includes("api.anthropic.com"));
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a truncated answer is not asked for again after the request is cancelled", async () => {
  const restoreEnvironment = withEnvironment(environments.claude);
  const controller = new AbortController();
  const fetchStub = stubFetch(() => {
    controller.abort();
    return claudeReply({ ok: true }, { stop_reason: "max_tokens" });
  });
  const usageLog = captureUsageLog();
  try {
    const error = await rejection(() =>
      callClaudeStructured({ ...callOptions, timeoutMs: 10_000, signal: controller.signal })
    );
    assert.ok(error instanceof ClaudeCancelledError);
    assert.equal(fetchStub.calls.length, 1);
    // The usage log holds requests that were sent, and only those.
    assert.equal(usageLog.records().length, 1);
  } finally {
    usageLog.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("claude: a cancel while the reply is still arriving is reported as a cancel", async () => {
  // The headers have arrived and the body has not. The SDK reports an abort
  // at this point as a connection failure, which must not reach the student
  // as "the provider is unavailable, try again".
  const restoreEnvironment = withEnvironment(environments.claude);
  const fetchStub = stubFetch((call) =>
    new Response(
      new ReadableStream({
        start(stream) {
          call.signal?.addEventListener("abort", () =>
            stream.error(new DOMException("The operation was aborted.", "AbortError"))
          );
        },
      }),
      { headers: { "content-type": "application/json", "request-id": "req_test" } },
    )
  );
  const usageLog = captureUsageLog();
  try {
    const error = await rejection(() =>
      callClaudeStructured({ ...callOptions, timeoutMs: 10_000, signal: abortAfter(100) })
    );
    assert.ok(error instanceof ClaudeCancelledError);
    assert.equal(usageLog.records()[0].error, "ClaudeCancelledError");
  } finally {
    usageLog.restore();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the schedule loop starts no repair attempt after the request is cancelled", async () => {
  const controller = new AbortController();
  let calls = 0;
  const error = await rejection(() =>
    generateValidatedSchedule({
      budgetMs: 120_000,
      signal: controller.signal,
      callModel: async () => {
        calls += 1;
        controller.abort();
        return { placements: {} };
      },
      validate: () => {
        throw new Error("Block overlaps a class");
      },
    })
  );
  assert.ok(error instanceof ClaudeCancelledError);
  assert.equal(calls, 1);
});
