import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { aiProvidersFor, aiReceivers } from "../lib/server/ai-provider.ts";
import { DEFAULT_CLAUDE_MODEL } from "../lib/server/ai-route-settings.ts";

// `.env.example` is the only place a new owner learns the settings from, so
// it has to keep up with the code.

const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");

/** Every `NAME=value` line, whether active or commented out. */
const exampleSettings = new Map(
  [...example.matchAll(/^#?\s*([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((match) => [match[1], match[2]]),
);

function settingsReadByServerCode() {
  const directory = new URL("../lib/server/", import.meta.url);
  const names = new Set<string>();
  for (const file of readdirSync(directory)) {
    if (!file.endsWith(".ts")) continue;
    const source = readFileSync(new URL(file, directory), "utf8");
    // Read as `env.NAME`, or named in a string such as "ANTHROPIC_API_KEY".
    for (const match of source.matchAll(/(?:\benv\.|")((?:AI|ANTHROPIC|CANVAS|GOOGLE|OPENROUTER)_[A-Z0-9_]+)\b/g)) {
      names.add(match[1]);
    }
  }
  return [...names].sort();
}

function settingsReadByTheBuild() {
  const config = readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8");
  return [...config.matchAll(/loadEnv\(.*"([A-Z_]+)"\)/g)].map((match) => match[1]);
}

test(".env.example names every setting that the server and the build read", () => {
  const read = [...settingsReadByServerCode(), ...settingsReadByTheBuild()];
  assert.ok(["AI_PROVIDER", "ANTHROPIC_COACH_MODEL", "CANVAS_LINK_KEY", "GOOGLE_CLIENT_ID", "SITE_URL"].every((name) => read.includes(name)));
  for (const name of read) {
    assert.ok(exampleSettings.has(name), `${name} is read but missing from .env.example`);
  }
});

test(".env.example names no setting that nothing reads", () => {
  const read = new Set([...settingsReadByServerCode(), ...settingsReadByTheBuild()]);
  for (const name of exampleSettings.keys()) {
    assert.ok(read.has(name), `${name} is in .env.example but nothing reads it`);
  }
});

test("a copy of .env.example selects Claude and runs with no AI until a real key is set", () => {
  const active = Object.fromEntries(
    [...example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((match) => [match[1], match[2]]),
  );
  assert.deepEqual(aiReceivers(active), []);
  assert.deepEqual(aiReceivers({ ...active, AI_PROVIDER: "openrouter" }), []);
  const withKeys = { ...active, ANTHROPIC_API_KEY: "sk-ant-test", OPENROUTER_API_KEY: "sk-or-test" };
  assert.deepEqual(aiReceivers(withKeys), ["claude"], "the fallback is off until the owner turns it on");
  assert.equal(aiProvidersFor("schedule", withKeys)[0].model, DEFAULT_CLAUDE_MODEL);
});

test(".env.example shows the current default Claude model and no older one", () => {
  assert.equal(exampleSettings.get("ANTHROPIC_MODEL"), DEFAULT_CLAUDE_MODEL);
  assert.equal(exampleSettings.get("ANTHROPIC_COACH_MODEL"), DEFAULT_CLAUDE_MODEL);
  const claudeModels = example.match(/claude-[a-z]+-[0-9][0-9a-z-]*/g) ?? [];
  assert.deepEqual([...new Set(claudeModels)], [DEFAULT_CLAUDE_MODEL]);
});
