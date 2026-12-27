import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { aiProvidersFor, aiReceivers } from "../lib/server/ai-provider.ts";
import { aiSettingProblems } from "../lib/server/ai-settings-report.ts";

const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
const aiSettings = [...example.matchAll(/^#?\s*((?:AI|ANTHROPIC|OPENROUTER)_[A-Z0-9_]+)=(.*)$/gm)]
  .map((match) => [match[1], match[2]] as const);

const allRight = {
  ...Object.fromEntries(aiSettings),
  ANTHROPIC_API_KEY: "sk-ant-test",
  OPENROUTER_API_KEY: "sk-or-test",
};

/** What names LoadLens to OpenRouter can be any text. */
const ANY_TEXT = ["OPENROUTER_SITE_URL", "OPENROUTER_APP_NAME"];

test("the settings of .env.example, all in use and with real keys, are all of use", () => {
  assert.deepEqual(aiSettingProblems(allRight), []);
});

test("each AI setting that LoadLens cannot use is named, and its value is not", () => {
  for (const [setting] of aiSettings) {
    const problems = aiSettingProblems({ ...allRight, [setting]: "“no use”" });
    assert.equal(problems.length, ANY_TEXT.includes(setting) ? 0 : 1, setting);
    for (const { message } of problems) {
      assert.match(message, new RegExp(`^${setting} \\S.*, so \\S`));
      assert.doesNotMatch(message, /no use/);
    }
  }
});

test("a limit that is no whole number above 0 stays what it is without the setting", () => {
  const limits = [
    ["AI_DAILY_REQUESTS_PER_OWNER", 30],
    ["AI_DAILY_REQUESTS_PER_ADDRESS", 20],
    ["AI_DAILY_REQUESTS_TOTAL", 50],
    ["AI_REQUESTS_PER_MINUTE_PER_ADDRESS", 10],
  ] as const;
  for (const [setting, standard] of limits) {
    for (const value of ["-5", "2.5", "ten"]) {
      assert.deepEqual(aiSettingProblems({ ...allRight, [setting]: value }), [{
        message: `${setting} is no whole number above 0, so the limit stays ${standard}`,
      }]);
    }
    for (const value of ["7", " 7 ", "", "  "]) {
      assert.deepEqual(aiSettingProblems({ ...allRight, [setting]: value }), []);
    }
  }
});

test("a limit of 0 turns the AI off, and the log says which one", () => {
  for (const setting of [
    "AI_DAILY_REQUESTS_PER_OWNER",
    "AI_DAILY_REQUESTS_PER_ADDRESS",
    "AI_DAILY_REQUESTS_TOTAL",
    "AI_REQUESTS_PER_MINUTE_PER_ADDRESS",
  ]) {
    const env = { ...allRight, [setting]: " 0 " };
    assert.deepEqual(aiReceivers(env), [], setting);
    assert.deepEqual(aiProvidersFor("coach", env), [], setting);
    assert.deepEqual(aiSettingProblems(env), [{ message: `${setting} is 0, so the AI features are off` }]);
  }
});
