import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";
import { askBuiltSite } from "./helpers/built-site.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";

// Which address gets a file and which one the worker is Cloudflare's decision,
// by wrangler.jsonc. `pnpm start` runs Cloudflare's own router on this computer,
// and these tests ask it. They also ask the stand-in of the browser tests
// (helpers/built-site.ts), which has to answer the same. Run `pnpm build` first.

/** What a browser says when somebody opens an address, and not when a page asks for something. */
const OPENS = { "sec-fetch-mode": "navigate" };

const NO_STORE = "no-store";
const ASK_AGAIN = "public, max-age=0, must-revalidate";
const FOREVER = "public, max-age=31536000, immutable";

type Question = {
  what: string;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  status: number;
  /** The headers of the answer that this address is about. */
  answers: Record<string, string>;
  holds?: RegExp;
};

const QUESTIONS: Question[] = [
  {
    what: "the page is a file, and no browser keeps it",
    path: "/",
    headers: OPENS,
    status: 200,
    answers: { "cache-control": NO_STORE, "content-type": "text/html; charset=utf-8" },
    holds: /Opening your week…/,
  },
  {
    what: "the page is the same with the outcome of a sign-in in its address",
    path: "/?failed=sign-in",
    headers: OPENS,
    status: 200,
    answers: { "cache-control": NO_STORE, "content-type": "text/html; charset=utf-8" },
    holds: /Opening your week…/,
  },
  {
    what: "an address that is not there gets a page that says so",
    path: "/nothing-here",
    headers: OPENS,
    status: 404,
    answers: { "cache-control": ASK_AGAIN, "content-type": "text/html; charset=utf-8" },
    holds: /There is nothing at this address/,
  },
  {
    what: "a request of a page goes to the worker",
    path: "/api/opening",
    status: 200,
    answers: { "cache-control": NO_STORE, "content-type": "application/json" },
    holds: /"aiReceivers":/,
  },
  {
    what: "a browser that comes from Google gets to the worker too",
    path: "/api/account/arrived",
    headers: OPENS,
    status: 303,
    answers: { "cache-control": NO_STORE, location: "/" },
  },
  {
    what: "an address that the API does not have is refused by the worker, also when somebody opens it",
    path: "/api/nothing-here",
    headers: OPENS,
    status: 404,
    answers: { "cache-control": NO_STORE, "content-type": "application/json" },
  },
  {
    what: "a request in another way than its address takes is told which ones there are",
    path: "/api/planner-state?scope=weekly",
    method: "POST",
    status: 405,
    answers: { allow: "DELETE, GET, PUT", "cache-control": NO_STORE, "content-type": "application/json" },
  },
  {
    what: "a file of another version is not there, and a browser asks for it again",
    path: "/assets/index-of-another-version.js",
    headers: { "sec-fetch-mode": "cors" },
    status: 404,
    answers: { "cache-control": ASK_AGAIN, "content-type": "text/html; charset=utf-8" },
  },
];

type Answer = { status: number; headers: Record<string, unknown>; text: string };

/** `fetch` would say itself how it asks, so this uses Node's own client. */
function askOver(origin: string, { headers, method = "GET", path }: Pick<Question, "headers" | "method" | "path">) {
  return new Promise<Answer>((resolve, reject) => {
    const sent = httpRequest(new URL(path, origin), { headers, method }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (part: string) => { text += part; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, text }));
    });
    sent.on("error", reject);
    sent.end();
  });
}

async function freePort() {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Starts the site as `pnpm start` does, and waits until it says that it is there. */
async function startSite() {
  const port = await freePort();
  const site = spawn(
    process.execPath,
    ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", String(port), "--strictPort"],
    { cwd: fileURLToPath(new URL("..", import.meta.url)), stdio: ["ignore", "pipe", "pipe"] },
  );
  let said = "";
  await new Promise<void>((resolve, reject) => {
    const listen = (part: Buffer) => {
      said += part;
      if (said.includes(String(port))) resolve();
    };
    site.stdout.on("data", listen);
    site.stderr.on("data", listen);
    site.on("exit", (code) => reject(new Error(`pnpm start ended with ${code}: ${said}`)));
  });
  return {
    origin: `http://127.0.0.1:${port}`,
    stop: () => new Promise<void>((resolve) => {
      site.removeAllListeners("exit");
      site.on("exit", () => resolve());
      site.kill();
    }),
  };
}

let site: Awaited<ReturnType<typeof startSite>>;
let restoreEnvironment: () => void;
before(async () => {
  restoreEnvironment = withEnvironment({});
  site = await startSite();
});
after(async () => {
  await site?.stop();
  restoreEnvironment();
});

for (const { answers, holds, status, what, ...question } of QUESTIONS) {
  test(`router: ${what}`, async () => {
    const real = await askOver(site.origin, question);
    const { headers, method, path } = question;
    const response = await askBuiltSite(new Request(new URL(path, site.origin), { headers, method }), { DB: createFakeD1() });
    const standIn: Answer = {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      text: await response.text(),
    };
    for (const [who, answer] of Object.entries({ "Cloudflare's router": real, "the stand-in": standIn })) {
      assert.equal(answer.status, status, who);
      for (const [name, value] of Object.entries(answers)) assert.equal(answer.headers[name], value, `${who}: ${name}`);
      assert.equal(answer.headers["x-content-type-options"], "nosniff", who);
      if (holds) assert.match(answer.text, holds, who);
    }
    assert.equal(standIn.text, real.text);
  });
}

test("router: a browser keeps a file whose name changes with its content", async () => {
  const page = await askOver(site.origin, { path: "/" });
  const [, script] = /<script[^>]*\ssrc="([^"]+)"/.exec(page.text) ?? assert.fail("the page has no script");
  assert.equal((await askOver(site.origin, { path: script })).headers["cache-control"], FOREVER);
});
