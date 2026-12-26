import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// wrangler.jsonc is the Wrangler config for the owner's Cloudflare account.
// Wrangler reads it for the D1 migrations, and the build copies it for
// deployment (tests/rendered-wrangler-config.test.mts checks that copy).

const root = fileURLToPath(new URL("..", import.meta.url));

type SourceConfig = {
  account_id?: unknown;
  vars?: Record<string, unknown>;
  d1_databases?: Array<{ binding: string; migrations_dir?: string }>;
  observability?: unknown;
  workers_dev?: boolean;
  preview_urls?: boolean;
  triggers?: { crons?: string[] };
};

function sourceConfig(): SourceConfig {
  const path = resolve(root, "wrangler.jsonc");
  // TypeScript reads JSON with comments, as Wrangler does.
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  assert.equal(parsed.error, undefined, "wrangler.jsonc does not parse");
  return parsed.config as SourceConfig;
}

test("wrangler.jsonc: the DB binding applies the migrations in drizzle/", () => {
  const database = sourceConfig().d1_databases?.find((entry) => entry.binding === "DB");
  assert.ok(database?.migrations_dir, "the DB binding has no migrations_dir");
  const folder = resolve(root, database.migrations_dir);
  assert.equal(folder, resolve(root, "drizzle"));
  assert.ok(readdirSync(folder).some((name) => name.endsWith(".sql")));
});

test("wrangler.jsonc: no account id and no secret", () => {
  const config = sourceConfig();
  assert.equal(config.account_id, undefined);
  const secretNames = Object.keys(config.vars ?? {}).filter((name) => /(KEY|TOKEN|SECRET)$/.test(name));
  assert.deepEqual(secretNames, []);
});

test("wrangler.jsonc: Cloudflare keeps the server's own log lines and nothing else", () => {
  // The log of an invocation holds the headers of the request, the visitor's IP
  // address among them. A trace holds the addresses that the server fetches, and a
  // student's Canvas calendar link is one of them, which is a secret. Cloudflare
  // turns traces on by default from a later compatibility date.
  assert.deepEqual(sourceConfig().observability, {
    enabled: true,
    logs: { enabled: true, invocation_logs: false },
    traces: { enabled: false },
  });
});

test("wrangler.jsonc: the app has one public address", () => {
  // A preview address would show an old or unfinished version with the same database.
  const { workers_dev, preview_urls } = sourceConfig();
  assert.deepEqual({ workers_dev, preview_urls }, { workers_dev: true, preview_urls: false });
});

test("wrangler.jsonc: one Cron Trigger runs the cleanup of unused plans once a day", () => {
  // Workers Free allows five Cron Triggers per account. LoadLens uses one,
  // at a fixed minute and hour (UTC) every day. worker/index.ts handles it.
  const crons = sourceConfig().triggers?.crons ?? [];
  assert.equal(crons.length, 1);
  assert.match(crons[0], /^\d{1,2} \d{1,2} \* \* \*$/);
});
