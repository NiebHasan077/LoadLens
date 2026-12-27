import assert from "node:assert/strict";
import test from "node:test";
import { AI_CONSENT_HEADER, aiNoticeId } from "../lib/loadlens/ai-notice.ts";
import { askBuiltSite } from "./helpers/built-site.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { claudeReply, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";

// The built worker reports its settings with the first request it gets, so the
// first test has a file, and with it a server, of its own.

type Env = Parameters<typeof askBuiltSite>[1];

const DRAFT = {
  draft: {
    title: "Read chapter 4",
    earliestStartAt: null,
    deadline: null,
    estimatedMinutes: 60,
    priority: null,
    splittingAllowed: null,
    minimumBlockMinutes: null,
    preferredLocation: null,
  },
  explicitFields: ["title", "estimatedMinutes"],
};

const askForOpening = (env: Env) => askBuiltSite(new Request("http://localhost/api/opening"), env);

const askForDraft = (env: Env) => askBuiltSite(new Request("http://localhost/api/claude/task-draft", {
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
}), env);

test("the server's log names each AI setting that is of no use, once and without its value, and the AI answers", async (t) => {
  const settings = {
    ANTHROPIC_API_KEY: "sk-ant-SECRET",
    ANTHROPIC_EFFORT: "turbo",
    AI_FALLBACK_PROVIDER: "openruter",
    AI_DAILY_REQUESTS_TOTAL: "fifty",
  };
  const restoreEnvironment = withEnvironment(settings);
  const fetchStub = stubFetch(() => claudeReply(DRAFT));
  const warn = t.mock.method(console, "warn", () => {});
  try {
    assert.equal((await askForOpening({ DB: createFakeD1() })).status, 200);
    assert.equal((await askForDraft({ DB: createFakeD1() })).status, 200);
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

test("a limit that Cloudflare's dashboard stores as a number holds like one that is a text", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply(DRAFT));
  const DB = createFakeD1();
  const receivers = async (env: Env) => {
    const response = await askForOpening(env);
    assert.equal(response.status, 200);
    return ((await response.json()) as { aiReceivers: string[] }).aiReceivers;
  };
  try {
    const once = { AI_DAILY_REQUESTS_PER_ADDRESS: 1, DB };
    assert.deepEqual(await receivers(once), ["claude"]);
    assert.equal((await askForDraft(once)).status, 200);
    assert.equal((await askForDraft(once)).status, 429);
    assert.equal(fetchStub.calls.length, 1);

    assert.deepEqual(await receivers({ AI_DAILY_REQUESTS_TOTAL: 0, DB }), []);
  } finally {
    fetchStub.restore();
    restoreEnvironment();
  }
});
