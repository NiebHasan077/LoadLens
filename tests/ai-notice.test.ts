import assert from "node:assert/strict";
import test from "node:test";
import { coachEvaluationCases } from "../evaluations/coach/v1/cases.ts";
import { evaluateCoachCase } from "../evaluations/coach/v1/harness.ts";
import { AI_CONSENT_HEADER, aiNoticeId, whoReceives } from "../lib/loadlens/ai-notice.ts";
import { consentRefusal } from "../lib/server/ai-consent.ts";
import { aiReceivers } from "../lib/server/ai-provider.ts";
import { claudeReply, stubFetch } from "./helpers/provider-harness.ts";

const CLAUDE_KEY = { ANTHROPIC_API_KEY: "sk-ant-test" };
const OPENROUTER_KEY = { OPENROUTER_API_KEY: "sk-or-test" };

test("the providers that receive a student's data are the one that answers and its fallback", () => {
  assert.deepEqual(aiReceivers(CLAUDE_KEY), ["claude"]);
  assert.deepEqual(aiReceivers({ ...OPENROUTER_KEY, AI_PROVIDER: "openrouter" }), ["openrouter"]);
  const both = { ...CLAUDE_KEY, ...OPENROUTER_KEY };
  assert.deepEqual(aiReceivers(both), ["claude"], "a key alone turns no fallback on");
  assert.deepEqual(aiReceivers({ ...both, AI_FALLBACK_PROVIDER: "openrouter" }), ["claude", "openrouter"]);
  assert.deepEqual(aiReceivers({ ...CLAUDE_KEY, AI_FALLBACK_PROVIDER: "openrouter" }), ["claude"], "a fallback without a key receives nothing");
  assert.deepEqual(aiReceivers({ ...both, AI_FALLBACK_PROVIDER: "other" }), ["claude"]);
  const forTheCoachOnly = { ...both, AI_FALLBACK_PROVIDER: "openrouter", OPENROUTER_MODEL: "no model" };
  assert.deepEqual(aiReceivers(forTheCoachOnly), ["claude", "openrouter"], "a fallback of one feature receives its data");
});

test("nobody receives anything while the AI cannot answer", () => {
  assert.deepEqual(aiReceivers({}), []);
  assert.deepEqual(aiReceivers({ ANTHROPIC_API_KEY: "replace_with_your_key" }), []);
  assert.deepEqual(aiReceivers(OPENROUTER_KEY), [], "the key of a provider that is not selected");
  assert.deepEqual(aiReceivers({ ...CLAUDE_KEY, AI_PROVIDER: "claud" }), []);
});

test("another provider makes another notice, and each notice names all who receive the data", () => {
  const notices = [["claude"], ["openrouter"], ["claude", "openrouter"], ["openrouter", "claude"]] as const;
  assert.equal(new Set(notices.map((receivers) => aiNoticeId(receivers))).size, notices.length);
  assert.equal(aiNoticeId([]), null);
  assert.match(String(aiNoticeId(["claude"])), /^\d+-claude$/, "the version of the text comes first");
  for (const receivers of notices) {
    const text = whoReceives(receivers).join(" ");
    assert.equal(text.includes("Anthropic"), receivers.some((receiver) => receiver === "claude"));
    assert.equal(text.includes("OpenRouter"), receivers.some((receiver) => receiver === "openrouter"));
  }
});

function asked(notice?: string | null) {
  const headers = new Headers();
  if (notice) headers.set(AI_CONSENT_HEADER, notice);
  return new Request("http://localhost/api/claude/coach", { method: "POST", headers });
}

test("a request passes only with the notice that goes with today's providers", async () => {
  assert.equal(consentRefusal(asked(aiNoticeId(["claude"])), ["claude"]), null);
  for (const notice of [null, "0-claude", aiNoticeId(["openrouter"]), aiNoticeId(["claude"])]) {
    const refusal = consentRefusal(asked(notice), ["claude", "openrouter"]);
    assert.equal(refusal?.status, 403, `with the notice ${notice}`);
    const body = await refusal?.json() as Record<string, unknown>;
    // The Coach shows an answer of the type "error", and the other features its message.
    assert.equal(body.type, "error");
    assert.equal(body.code, "ai_consent_required");
    assert.match(String(body.message), /reload the page/i);
    assert.equal(refusal?.headers.get("cache-control"), "no-store");
  }
});

test("a live Coach evaluation, whose students are made up, agrees to the notice by itself", async () => {
  const provider = stubFetch(() => claudeReply({}));
  try {
    const testCase = coachEvaluationCases.find((candidate) => candidate.execution === undefined || candidate.execution === "model");
    assert.ok(testCase);
    await evaluateCoachCase(testCase, { mode: "live", baseUrl: "http://localhost:3000" });
    assert.equal(provider.calls.length, 1);
    assert.equal(provider.calls[0].headers.get(AI_CONSENT_HEADER), aiNoticeId(["claude"]));
  } finally {
    provider.restore();
  }
});
