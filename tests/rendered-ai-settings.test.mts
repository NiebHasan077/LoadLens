import assert from "node:assert/strict";
import test from "node:test";
import { AI_CONSENT_HEADER, aiNoticeId } from "../lib/loadlens/ai-notice.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";

// The built worker reports its settings with the first request it gets, so this
// test has a file, and with it a server, of its own.

test("the server's log names each AI setting that is of no use, once and without its value, and the AI answers", async (t) => {
  const settings = {
    ANTHROPIC_API_KEY: "sk-ant-SECRET",
    ANTHROPIC_EFFORT: "turbo",
    AI_FALLBACK_PROVIDER: "openruter",
    AI_DAILY_REQUESTS_TOTAL: "fifty",
  };
  const restoreEnvironment = withEnvironment(settings);
  const fetchStub = stubFetch(() => claudeReply({ draft: { title: "Read chapter 4" }, explicitFields: [] }));
  const warn = t.mock.method(console, "warn", () => {});
  try {
    const workerUrl = new URL("../dist/server/index.js", import.meta.url);
    const { default: worker } = await import(workerUrl.href);
    const send = (path: string, init?: RequestInit): Promise<Response> =>
      worker.fetch(
        new Request(`http://localhost${path}`, init),
        { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) }, DB: createFakeD1() },
        { waitUntil() {}, passThroughOnException() {} },
      );
    assert.equal((await send("/")).status, 200);
    await send("/api/claude/task-draft", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "cf-connecting-ip": "192.0.2.10",
        [AI_CONSENT_HEADER]: aiNoticeId(["claude"]) ?? "",
      },
      body: JSON.stringify({
        text: "Read chapter 4",
        context: {
          timezone: "America/Chicago",
          horizonStartAt: "2026-09-14T08:00:00-05:00",
          horizonEndAt: "2026-09-20T21:00:00-05:00",
        },
      }),
    });
    assert.equal(fetchStub.calls.length, 1, "Claude was asked");

    const reported = warn.mock.calls
      .map((call) => call.arguments)
      .filter(([message]) => /^(AI|ANTHROPIC|OPENROUTER)_/.test(String(message)));
    assert.deepEqual(reported, [
      ["AI_FALLBACK_PROVIDER names no provider, so there is no fallback", { expected: "claude or openrouter" }],
      ["ANTHROPIC_EFFORT is no effort, so medium is used", { expected: "low, medium, high, xhigh or max" }],
      ["AI_DAILY_REQUESTS_TOTAL is no whole number above 0, so the limit stays 50"],
    ]);
    const log = JSON.stringify(warn.mock.calls.map((call) => call.arguments));
    for (const value of Object.values(settings)) assert.ok(!log.includes(value), value);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});
