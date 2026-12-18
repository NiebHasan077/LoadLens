import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { ClaudeUnavailableError } from "../lib/server/ai-errors.ts";
import {
  DEFAULT_AI_PROVIDER,
  resolveAiProvider,
  selectedAiProvider,
} from "../lib/server/ai-provider.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";

const claudeKey = "sk-ant-test";
const openRouterKey = "sk-or-test";

test("Claude is the provider when AI_PROVIDER is not set", () => {
  assert.equal(DEFAULT_AI_PROVIDER, "claude");
  assert.equal(selectedAiProvider({}), "claude");
  assert.equal(selectedAiProvider({ AI_PROVIDER: "" }), "claude");
  assert.equal(selectedAiProvider({ AI_PROVIDER: "   " }), "claude");
});

test("AI_PROVIDER names the provider, in any letter case", () => {
  assert.equal(selectedAiProvider({ AI_PROVIDER: "claude" }), "claude");
  assert.equal(selectedAiProvider({ AI_PROVIDER: "openrouter" }), "openrouter");
  assert.equal(selectedAiProvider({ AI_PROVIDER: " OpenRouter " }), "openrouter");
  assert.equal(selectedAiProvider({ AI_PROVIDER: "CLAUDE" }), "claude");
});

test("an AI_PROVIDER that is not a known provider is refused, whichever keys are set", () => {
  for (const name of ["gemini", "anthropic", "claude,openrouter", "open router"]) {
    assert.throws(
      () =>
        resolveAiProvider({
          AI_PROVIDER: name,
          ANTHROPIC_API_KEY: claudeKey,
          OPENROUTER_API_KEY: openRouterKey,
        }),
      (error: unknown) => {
        assert.ok(error instanceof ClaudeUnavailableError, name);
        assert.match(error.message, /AI_PROVIDER/);
        // The message names the setting and never repeats a value from the environment.
        assert.equal(error.message.includes(name), false);
        return true;
      },
    );
  }
});

test("both keys set: the selected provider is used with its own key", () => {
  const keys = { ANTHROPIC_API_KEY: claudeKey, OPENROUTER_API_KEY: openRouterKey };
  assert.deepEqual(resolveAiProvider(keys), { provider: "claude", apiKey: claudeKey });
  assert.deepEqual(
    resolveAiProvider({ ...keys, AI_PROVIDER: "claude" }),
    { provider: "claude", apiKey: claudeKey },
  );
  assert.deepEqual(
    resolveAiProvider({ ...keys, AI_PROVIDER: "openrouter" }),
    { provider: "openrouter", apiKey: openRouterKey },
  );
});

test("one key set: it is used only when its provider is the selected one", () => {
  assert.deepEqual(
    resolveAiProvider({ ANTHROPIC_API_KEY: ` ${claudeKey} ` }),
    { provider: "claude", apiKey: claudeKey },
  );
  assert.deepEqual(
    resolveAiProvider({ AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: openRouterKey }),
    { provider: "openrouter", apiKey: openRouterKey },
  );
  // The other provider's key never switches the provider.
  assert.throws(
    () => resolveAiProvider({ OPENROUTER_API_KEY: openRouterKey }),
    ClaudeUnavailableError,
  );
  assert.throws(
    () => resolveAiProvider({ AI_PROVIDER: "openrouter", ANTHROPIC_API_KEY: claudeKey }),
    ClaudeUnavailableError,
  );
});

test("no key set, or only the .env.example placeholders: no provider is available", () => {
  assert.throws(() => resolveAiProvider({}), ClaudeUnavailableError);
  assert.throws(() => resolveAiProvider({ AI_PROVIDER: "openrouter" }), ClaudeUnavailableError);
  assert.throws(
    () => resolveAiProvider({ ANTHROPIC_API_KEY: "replace_with_your_key" }),
    ClaudeUnavailableError,
  );
  assert.throws(
    () =>
      resolveAiProvider({
        AI_PROVIDER: "openrouter",
        OPENROUTER_API_KEY: "replace_with_your_openrouter_key",
      }),
    ClaudeUnavailableError,
  );
});

// The scheduler reads no provider setting at all. This pins that down, so a
// plan is always available when resolveAiProvider refuses. The routes' own
// 503 answers with no key are checked in rendered-ai-routes.test.mts.
test("the local scheduler builds a plan with no provider setting present", () => {
  const restoreEnvironment = withEnvironment({});
  try {
    assert.throws(() => resolveAiProvider(process.env), ClaudeUnavailableError);
    const scenario = createDemoScenario();
    const plan = buildPlan({
      fixedEvents: scenario.fixedEvents,
      tasks: scenario.tasks,
      availability: scenario.availability,
      settings: scenario.settings,
    });
    assert.ok(plan.blocks.length > 0);
    assert.notEqual(plan.feasibility, "infeasible");
  } finally {
    restoreEnvironment();
  }
});
