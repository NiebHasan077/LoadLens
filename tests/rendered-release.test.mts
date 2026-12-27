import assert from "node:assert/strict";
import { execFile, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { filesOfBuild } from "../scripts/put-online.ts";

// `pnpm release` runs where everybody can read the log. This runs its script with the
// real Wrangler against a stand-in for Cloudflare that gives the token no right.
// tests/put-online.test.ts has what the script does when it may. Run `pnpm build` first.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "a-token-of-nobody";
const EMAIL = "somebody@example.com";
const NAMES = [`${EMAIL}'s Account`, "The Account of Somebody"];

test("release: this build has only files that the next release can take over", async () => {
  const files = await filesOfBuild(`${ROOT}dist/client`);
  assert.ok(files.some((name) => /^assets\/index-.+\.js$/.test(name)), files.join(" "));
});

type Surroundings = {
  /** The account that the owner has named. */
  account?: string;
  /** What Cloudflare says to a token that has no right. */
  refusal?: { code?: number; documentation_url?: string; message: string };
  token?: string;
  /** Comes in place of Cloudflare's answers. */
  whenAsked?: (release: ChildProcess) => void;
};

/** Runs the script against a Cloudflare that gives a token no right, and gives what everybody could read. */
async function release(t: TestContext, {
  account = ACCOUNT,
  refusal = { code: 10_000, message: "Authentication error" },
  token = TOKEN,
  whenAsked,
}: Surroundings = {}) {
  const answers: Record<string, unknown> = {
    "/accounts": NAMES.map((name, index) => ({ id: index === 0 ? ACCOUNT : "f".repeat(32), name })),
    "/user": { email: EMAIL, id: "somebody" },
    "/user/tokens/verify": { id: "token", status: "active" },
  };
  const asked: string[] = [];
  let script: ChildProcess;
  const cloudflare = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "", "http://localhost");
    asked.push(pathname);
    if (whenAsked) return whenAsked(script);
    const result = answers[pathname] ?? null;
    const errors = result ? [] : [refusal];
    response.writeHead(result ? 200 : 403, { "content-type": "application/json" });
    response.end(JSON.stringify({ errors, messages: [], result, success: result !== null }));
  });
  await new Promise<void>((resolve) => cloudflare.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    cloudflare.close();
    // A Wrangler that is still there would wait for its answer for ever.
    cloudflare.closeAllConnections();
  });
  const address = `http://127.0.0.1:${(cloudflare.address() as AddressInfo).port}`;
  // Wrangler remembers an account that it has found once.
  const memory = await mkdtemp(join(tmpdir(), "loadlens-wrangler-"));
  t.after(() => rm(memory, { force: true, recursive: true }));

  const { code, log } = await new Promise<{ code: unknown; log: string }>((resolve) => {
    script = execFile(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/release.ts"], {
      cwd: ROOT,
      env: {
        ...process.env,
        // Wrangler itself hides the names on GitHub, but not on the owner's computer.
        CI: "",
        CLOUDFLARE_ACCOUNT_ID: account,
        CLOUDFLARE_API_BASE_URL: address,
        CLOUDFLARE_API_TOKEN: token,
        SITE_URL: address,
        WRANGLER_CACHE_DIR: memory,
        WRANGLER_LOG_PATH: ".wrangler/wrangler.log",
        WRANGLER_SEND_METRICS: "false",
      },
    }, (error, stdout, stderr) => resolve({ code: error?.code, log: stripVTControlCharacters(stdout + stderr) }));
  });
  return { address, asked, code, log };
}

test("release: the log says why Wrangler failed, and nothing about the account or the site", async (t) => {
  const { address, asked, code, log } = await release(t);

  assert.equal(code, 1);
  assert.match(log, /^wrangler deployments failed\. .*Authentication error \[code: 10000\]$/m);
  // Wrangler has asked who the token belongs to, and has written that down.
  assert.ok(asked.includes("/user"));
  for (const secret of [ACCOUNT, EMAIL, TOKEN, address]) assert.ok(!log.includes(secret), log);
});

test("release: the log has a reason that Cloudflare gives without a code, and nothing private in it", async (t) => {
  const { address, code, log } = await release(t, {
    refusal: {
      documentation_url: "https://developers.cloudflare.com/api/",
      message: `The token of ${EMAIL} may not change loadlens.somebody.workers.dev at ${ACCOUNT}`,
    },
  });

  assert.equal(code, 1);
  assert.match(log, /^wrangler deployments failed\. .* The token of … may not change … at … .*https:\/\/developers\.cloudflare\.com\/api\/$/m);
  for (const secret of [ACCOUNT, EMAIL, TOKEN, address]) assert.ok(!log.includes(secret), log);
});

test("release: the log lists no account when the owner has named none and Wrangler finds two", async (t) => {
  const { code, log } = await release(t, { account: "" });

  assert.equal(code, 1);
  assert.match(log, /^wrangler deployments failed\. More than one account available/m);
  for (const secret of [ACCOUNT, EMAIL, ...NAMES]) assert.ok(!log.includes(secret), log);
});

test("release: the log shows no part of a token that was stored with a line break in it", async (t) => {
  const { code, log } = await release(t, { token: "the-first-half\nthe-second-half" });

  assert.equal(code, 1);
  assert.match(log, /^wrangler deployments failed\. Headers\.set: "…$/m);
  assert.doesNotMatch(log, /half/);
});

test("release: whoever stops it does not wait for Cloudflare", { timeout: 20_000 }, async (t) => {
  const { code, log } = await release(t, { whenAsked: (script) => script.kill("SIGINT") });

  assert.equal(code, 1);
  assert.match(log, /^The release was stopped\.$/m);
});
