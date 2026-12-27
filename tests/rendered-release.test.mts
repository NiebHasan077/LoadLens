import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

// `pnpm release` runs where everybody can read the log. This runs its script with the
// real Wrangler against a stand-in for Cloudflare that gives the token no right.
// tests/put-online.test.ts has what the script does when it may. Run `pnpm build` first.

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const TOKEN = "a-token-of-nobody";
const EMAIL = "somebody@example.com";

test("release: the log says why Wrangler failed, and nothing about the account or the site", async (t) => {
  const answers: Record<string, unknown> = {
    "/accounts": [{ id: ACCOUNT, name: `${EMAIL}'s Account` }],
    "/user": { email: EMAIL, id: "somebody" },
    "/user/tokens/verify": { id: "token", status: "active" },
  };
  const asked: string[] = [];
  const cloudflare = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "", "http://localhost");
    asked.push(pathname);
    const result = answers[pathname] ?? null;
    const errors = result ? [] : [{ code: 10_000, message: "Authentication error" }];
    response.writeHead(result ? 200 : 403, { "content-type": "application/json" });
    response.end(JSON.stringify({ errors, messages: [], result, success: result !== null }));
  });
  await new Promise<void>((resolve) => cloudflare.listen(0, "127.0.0.1", resolve));
  t.after(() => cloudflare.close());
  const address = `http://127.0.0.1:${(cloudflare.address() as AddressInfo).port}`;

  const { code, log } = await new Promise<{ code: unknown; log: string }>((resolve) => {
    execFile(process.execPath, ["--experimental-strip-types", "--no-warnings", "scripts/release.ts"], {
      cwd: ROOT,
      env: {
        ...process.env,
        CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
        CLOUDFLARE_API_BASE_URL: address,
        CLOUDFLARE_API_TOKEN: TOKEN,
        SITE_URL: address,
        WRANGLER_LOG_PATH: ".wrangler/wrangler.log",
        WRANGLER_SEND_METRICS: "false",
      },
    }, (error, stdout, stderr) => resolve({ code: error?.code, log: stripVTControlCharacters(stdout + stderr) }));
  });

  assert.equal(code, 1);
  assert.match(log, /^wrangler deployments failed\. .*Authentication error \[code: 10000\]$/m);
  // Wrangler has asked who the token belongs to, and has written that down.
  assert.ok(asked.includes("/user"));
  for (const secret of [ACCOUNT, EMAIL, TOKEN, address]) assert.ok(!log.includes(secret), log);
});
