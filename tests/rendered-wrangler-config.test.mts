import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// The Wrangler config that `pnpm build` writes for deployment, so run the
// build first. The source is wrangler.jsonc (tests/wrangler-config.test.ts);
// the Cloudflare Vite plugin turns it into dist/server/wrangler.json, which
// `wrangler deploy` uses.

const configUrl = new URL("../dist/server/wrangler.json", import.meta.url);

type D1Entry = { binding: string };
type DeployConfig = {
  compatibility_date: string;
  compatibility_flags?: string[];
  d1_databases?: D1Entry[];
  account_id?: string;
  keep_vars?: boolean;
  vars?: Record<string, unknown>;
  triggers?: { crons?: string[] };
  observability?: { logs?: { invocation_logs?: boolean }; traces?: { enabled?: boolean } };
  workers_dev?: boolean;
  preview_urls?: boolean;
};

async function deployConfig(): Promise<DeployConfig> {
  return JSON.parse(await readFile(configUrl, "utf8")) as DeployConfig;
}

test("deploy config: Node compatibility is on, for the parts of the Claude SDK that import Node's modules", async () => {
  const config = await deployConfig();
  assert.ok(config.compatibility_flags?.includes("nodejs_compat"));
});

test("deploy config: request.signal aborts when the browser disconnects", async () => {
  // Cloudflare turns this on from the 2026-11-17 compatibility date.
  const { compatibility_date, compatibility_flags = [] } = await deployConfig();
  assert.ok(!compatibility_flags.includes("disable_request_signal"));
  assert.ok(compatibility_date >= "2026-11-17", compatibility_date);
});

test("deploy config: a deployment keeps the settings that the owner made in Cloudflare's dashboard", async () => {
  assert.equal((await deployConfig()).keep_vars, true);
});

test("deploy config: the DB binding is there", async () => {
  const config = await deployConfig();
  assert.ok(config.d1_databases?.some((entry) => entry.binding === "DB"), "no D1 binding named DB");
});

test("deploy config: no account id and no secret in plain text", async () => {
  const config = await deployConfig();
  assert.equal(config.account_id, undefined);
  const secretNames = Object.keys(config.vars ?? {}).filter((name) => /(KEY|TOKEN|SECRET)$/.test(name));
  assert.deepEqual(secretNames, []);
});

test("deploy config: the daily cleanup of unused plans is scheduled", async () => {
  const crons = (await deployConfig()).triggers?.crons ?? [];
  assert.equal(crons.length, 1);
  assert.match(crons[0], /^\d{1,2} \d{1,2} \* \* \*$/);
});

test("deploy config: no log of requests or fetches, and one public address", async () => {
  const { observability, workers_dev, preview_urls } = await deployConfig();
  assert.equal(observability?.logs?.invocation_logs, false);
  assert.equal(observability?.traces?.enabled, false);
  assert.deepEqual({ workers_dev, preview_urls }, { workers_dev: true, preview_urls: false });
});
