import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { aiProvidersFor, aiProviderProblems } from "../lib/server/ai-provider.ts";
import type { AiRoute } from "../lib/server/ai-route-settings.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";

const CLAUDE = { ANTHROPIC_API_KEY: "sk-ant-test" };
const OPENROUTER = { OPENROUTER_API_KEY: "sk-or-test" };
const BOTH = { ...CLAUDE, ...OPENROUTER };
const WITH_FALLBACK = { ...BOTH, AI_FALLBACK_PROVIDER: "openrouter" };
const ROUTES: AiRoute[] = ["coach", "taskDraft", "syllabus", "schedule"];

type Environment = Record<string, string | undefined>;

const providers = (env: Environment, route: AiRoute = "schedule") =>
  aiProvidersFor(route, env).map(({ provider }) => provider);
const problems = (env: Environment) => aiProviderProblems(env).map(({ message }) => message);

test("Claude is the provider when AI_PROVIDER is not set", () => {
  for (const setting of [{}, { AI_PROVIDER: "" }, { AI_PROVIDER: "   " }]) {
    assert.deepEqual(providers({ ...BOTH, ...setting }), ["claude"]);
  }
});

test("AI_PROVIDER names the provider, in any letter case", () => {
  assert.deepEqual(providers({ ...BOTH, AI_PROVIDER: "claude" }), ["claude"]);
  assert.deepEqual(providers({ ...BOTH, AI_PROVIDER: "openrouter" }), ["openrouter"]);
  assert.deepEqual(providers({ ...BOTH, AI_PROVIDER: " OpenRouter " }), ["openrouter"]);
  assert.deepEqual(providers({ ...BOTH, AI_PROVIDER: "CLAUDE" }), ["claude"]);
});

test("nobody answers when AI_PROVIDER names no provider, whichever keys are set", () => {
  for (const name of ["gemini", "anthropic", "claude,openrouter", "open router", "constructor"]) {
    const env = { ...WITH_FALLBACK, AI_PROVIDER: name };
    for (const route of ROUTES) assert.deepEqual(aiProvidersFor(route, env), [], name);
    assert.deepEqual(problems(env), ["AI_PROVIDER names no provider, so the AI features are off"]);
  }
});

test("each provider is asked with its own key, and a key for the other one changes nothing", () => {
  const keys = (env: Environment) => aiProvidersFor("coach", env).map(({ apiKey }) => apiKey);
  assert.deepEqual(keys(BOTH), ["sk-ant-test"]);
  assert.deepEqual(keys({ ...BOTH, AI_PROVIDER: "openrouter" }), ["sk-or-test"]);
  assert.deepEqual(keys({ ANTHROPIC_API_KEY: " sk-ant-test " }), ["sk-ant-test"]);
  assert.deepEqual(keys(OPENROUTER), []);
  assert.deepEqual(keys({ ...CLAUDE, AI_PROVIDER: "openrouter" }), []);
});

test("nobody answers without a key, and the log names the key that is missing", () => {
  const isOff = "so the AI features are off";
  const cases: Array<[Environment, string]> = [
    [{}, `ANTHROPIC_API_KEY is not set, ${isOff}`],
    [OPENROUTER, `ANTHROPIC_API_KEY is not set, ${isOff}`],
    [{ ANTHROPIC_API_KEY: "replace_with_your_key" }, `ANTHROPIC_API_KEY is not set, ${isOff}`],
    [{ ...CLAUDE, AI_PROVIDER: "openrouter" }, `OPENROUTER_API_KEY is not set, ${isOff}`],
    [
      { AI_PROVIDER: "openrouter", OPENROUTER_API_KEY: "replace_with_your_openrouter_key" },
      `OPENROUTER_API_KEY is not set, ${isOff}`,
    ],
    // No request could carry it: the quotes came along when it was pasted.
    [{ ANTHROPIC_API_KEY: "“sk-ant-test”" }, `ANTHROPIC_API_KEY is no key, ${isOff}`],
  ];
  for (const [env, problem] of cases) {
    for (const route of ROUTES) assert.deepEqual(aiProvidersFor(route, env), []);
    assert.deepEqual(problems(env), [problem]);
  }
});

test("the fallback is named by AI_FALLBACK_PROVIDER and nothing else", () => {
  assert.deepEqual(providers(BOTH), ["claude"]);
  assert.deepEqual(providers({ ...BOTH, AI_FALLBACK_PROVIDER: "  " }), ["claude"]);
  assert.deepEqual(providers({ ...BOTH, AI_FALLBACK_PROVIDER: " OpenRouter " }), ["claude", "openrouter"]);
  assert.deepEqual(
    providers({ ...BOTH, AI_PROVIDER: "openrouter", AI_FALLBACK_PROVIDER: "claude" }),
    ["openrouter", "claude"],
  );
});

test("a wrong fallback leaves the provider that answers as it is, and the log names it", () => {
  const isAlone = "so there is no fallback";
  const cases: Array<[Environment, string]> = [
    [{ AI_FALLBACK_PROVIDER: "openruter" }, `AI_FALLBACK_PROVIDER names no provider, ${isAlone}`],
    [
      { AI_FALLBACK_PROVIDER: "claude" },
      `AI_FALLBACK_PROVIDER names the provider that is asked first, ${isAlone}`,
    ],
    [{ OPENROUTER_API_KEY: "" }, `OPENROUTER_API_KEY is not set, ${isAlone}`],
    [
      { OPENROUTER_API_KEY: "replace_with_your_openrouter_key" },
      `OPENROUTER_API_KEY is not set, ${isAlone}`,
    ],
    [{ OPENROUTER_API_KEY: "sk-or-“test”" }, `OPENROUTER_API_KEY is no key, ${isAlone}`],
  ];
  for (const [wrong, problem] of cases) {
    const env = { ...WITH_FALLBACK, ...wrong };
    for (const route of ROUTES) {
      assert.deepEqual(aiProvidersFor(route, env), aiProvidersFor(route, CLAUDE), problem);
    }
    assert.deepEqual(problems(env), [problem]);
  }
});

test("each route has the model and the effort that its provider's settings give it", () => {
  const asked = (env: Environment, route: AiRoute) =>
    aiProvidersFor(route, env).map(({ effort, model }) => `${model} at ${effort}`);
  const defaults: Array<[AiRoute, string, string]> = [
    ["coach", "claude-opus-5-5 at low", "google/gemini-3.7-flash at medium"],
    ["taskDraft", "claude-opus-5-5 at low", "google/gemini-3.7-flash at low"],
    ["syllabus", "claude-opus-5-5 at medium", "google/gemini-3.7-flash at low"],
    ["schedule", "claude-opus-5-5 at medium", "google/gemini-3.7-flash at low"],
  ];
  for (const [route, claude, openRouter] of defaults) {
    assert.deepEqual(asked(WITH_FALLBACK, route), [claude, openRouter], route);
  }
  const own = {
    ...WITH_FALLBACK,
    ANTHROPIC_MODEL: "claude-sonnet-5-5",
    ANTHROPIC_EFFORT: "high",
    ANTHROPIC_COACH_MODEL: "claude-haiku-5-5",
    ANTHROPIC_COACH_EFFORT: "medium",
    OPENROUTER_MODEL: "vendor/schedule-model",
    OPENROUTER_EFFORT: "xhigh",
    OPENROUTER_COACH_MODEL: "vendor/coach-model:free",
    OPENROUTER_COACH_EFFORT: "disabled",
  };
  const configured: Array<[AiRoute, string, string]> = [
    ["coach", "claude-haiku-5-5 at medium", "vendor/coach-model:free at disabled"],
    // On Claude, ANTHROPIC_EFFORT is for the schedule only.
    ["taskDraft", "claude-sonnet-5-5 at low", "vendor/schedule-model at xhigh"],
    ["syllabus", "claude-sonnet-5-5 at medium", "vendor/schedule-model at xhigh"],
    ["schedule", "claude-sonnet-5-5 at high", "vendor/schedule-model at xhigh"],
  ];
  for (const [route, claude, openRouter] of configured) {
    assert.deepEqual(asked(own, route), [claude, openRouter], route);
    // A provider is asked for the same whether it answers first or as the fallback.
    const swapped = { ...own, AI_PROVIDER: "openrouter", AI_FALLBACK_PROVIDER: "claude" };
    assert.deepEqual(asked(swapped, route), [openRouter, claude], route);
  }
  assert.deepEqual(problems(own), []);
});

test("an effort counts in any letter case, and an unknown one leaves the route its own", () => {
  const settings = [
    ["claude", "ANTHROPIC_EFFORT", "schedule", "medium"],
    ["claude", "ANTHROPIC_COACH_EFFORT", "coach", "low"],
    ["openrouter", "OPENROUTER_EFFORT", "schedule", "low"],
    ["openrouter", "OPENROUTER_COACH_EFFORT", "coach", "medium"],
  ] as const;
  for (const [provider, setting, route, own] of settings) {
    const env = { ...BOTH, AI_PROVIDER: provider };
    const effort = (value: string) => aiProvidersFor(route, { ...env, [setting]: value })[0].effort;
    assert.equal(effort(" High "), "high", setting);
    assert.equal(effort("XHIGH"), "xhigh", setting);
    assert.equal(effort(""), own, setting);
    assert.equal(effort("turbo"), own, setting);
    assert.deepEqual(problems({ ...env, [setting]: "High" }), []);
    assert.deepEqual(
      problems({ ...env, [setting]: "turbo" }),
      [`${setting} is no effort, so ${own} is used`],
    );
  }
});

test("a model name that cannot be one turns off what would use it, and never picks another model", () => {
  const others: AiRoute[] = ["taskDraft", "syllabus", "schedule"];
  const cases = [
    ["claude", "ANTHROPIC_COACH_MODEL", ["coach"], "the Coach is off"],
    ["claude", "ANTHROPIC_MODEL", others, "every AI feature but the Coach is off"],
    ["openrouter", "OPENROUTER_COACH_MODEL", ["coach"], "the Coach is off"],
    ["openrouter", "OPENROUTER_MODEL", others, "every AI feature but the Coach is off"],
  ] as const;
  // A key would go out with every request in the place of the model, and into the log.
  const keys = ["sk-ant-api03-", "sk-or-v1-", "GOCSPX-", ""].map((start) => start + "0a1B".repeat(12));
  const wrong = {
    claude: [...keys, "claude opus 5.5", "claude-opus-5-5,", `claude-${"x".repeat(160)}`, "opus-5-5", "anthropic/claude-opus-5.5"],
    openrouter: [...keys, "google/gemini flash", "google/gemini-3.7-flash,", `google/${"x".repeat(160)}`, "gemini-3.7-flash", "claude-opus-5-5"],
  };
  for (const [provider, setting, off, effect] of cases) {
    for (const name of wrong[provider]) {
      const env = { ...BOTH, AI_PROVIDER: provider, [setting]: name };
      for (const route of ROUTES) {
        const expected = (off as readonly AiRoute[]).includes(route) ? [] : [provider];
        assert.deepEqual(providers(env, route), expected, `${setting}: ${route}`);
      }
      assert.deepEqual(problems(env), [`${setting} is no model name, so ${effect}`]);
    }
  }
});

test("a fallback's model name that cannot be one takes only the fallback away", () => {
  const coach = { ...WITH_FALLBACK, OPENROUTER_COACH_MODEL: "gemini flash" };
  assert.deepEqual(providers(coach, "coach"), ["claude"]);
  assert.deepEqual(providers(coach, "schedule"), ["claude", "openrouter"]);
  assert.deepEqual(problems(coach), ["OPENROUTER_COACH_MODEL is no model name, so the Coach has no fallback"]);

  const others = { ...WITH_FALLBACK, OPENROUTER_MODEL: "gemini flash" };
  assert.deepEqual(providers(others, "coach"), ["claude", "openrouter"]);
  assert.deepEqual(providers(others, "schedule"), ["claude"]);
  assert.deepEqual(problems(others), [
    "OPENROUTER_MODEL is no model name, so every AI feature but the Coach has no fallback",
  ]);

  // The fallback stands in for a busy provider, never for one that is set wrong.
  const primary = { ...WITH_FALLBACK, ANTHROPIC_COACH_MODEL: "claude opus" };
  assert.deepEqual(providers(primary, "coach"), []);
});

test("a problem names each wrong setting once, says what LoadLens expects, and holds no value", () => {
  const wrong = {
    ...WITH_FALLBACK,
    ANTHROPIC_MODEL: "claude opus",
    ANTHROPIC_EFFORT: "turbo",
    OPENROUTER_MODEL: "gemini flash",
    OPENROUTER_EFFORT: "extreme",
    OPENROUTER_COACH_EFFORT: "extreme",
  };
  const found = aiProviderProblems(wrong);
  assert.deepEqual(found.map(({ message }) => message.split(" ")[0]).sort(), [
    "ANTHROPIC_EFFORT",
    "ANTHROPIC_MODEL",
    "OPENROUTER_COACH_EFFORT",
    "OPENROUTER_EFFORT",
    "OPENROUTER_MODEL",
  ]);
  for (const { expected, message } of found) {
    assert.match(expected ?? "", /^(a name such as [a-z0-9./-]+|low, medium, high, xhigh or max)$/, message);
  }
  for (const value of Object.values(wrong).filter((text) => text !== "openrouter")) {
    assert.doesNotMatch(JSON.stringify(found), new RegExp(value), value);
  }
});

// The scheduler reads no provider setting at all. This pins that down, so a
// plan is always available when no provider is. The routes' own 503 answers
// with no key are checked in rendered-ai-routes.test.mts.
test("the local scheduler builds a plan with no provider setting present", () => {
  const restoreEnvironment = withEnvironment({});
  try {
    assert.deepEqual(aiProvidersFor("schedule", process.env), []);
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
