import assert from "node:assert/strict";
import test from "node:test";
import { createFakeD1, quietServerWarnings } from "./helpers/fake-d1.ts";
import { createGoogle, GOOGLE_SETTINGS, ZOE } from "./helpers/google.ts";
import { setFetchResponder } from "./helpers/network-guard.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";

// The page is the same for everybody, and asks /api/opening for the rest: whose
// account is open, and who gets what a student sends to an AI. These tests ask
// the built worker, so run `pnpm build` first.

const ORIGIN = "https://loadlens.example";
const NOBODY = { browserPlans: {}, canSignIn: false, email: null };

/** A browser with its cookies, which `env` gives a database, or none. */
function openBrowser(env: { DB?: unknown } = { DB: createFakeD1() }) {
  const cookies = new Map<string, string>();
  return {
    cookies,
    async ask(path: string, init: RequestInit = {}): Promise<Response> {
      const { default: worker } = await import(new URL("../dist/server/index.js", import.meta.url).href);
      const headers = new Headers(init.headers);
      headers.set("cookie", [...cookies].map((cookie) => cookie.join("=")).join("; "));
      const response: Response = await worker.fetch(
        new Request(new URL(path, ORIGIN), { ...init, headers }),
        env,
        { waitUntil() {}, passThroughOnException() {} },
      );
      for (const header of response.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(header) ?? assert.fail(header);
        cookies.set(name, value);
      }
      return response;
    },
  };
}

async function signIn({ ask }: ReturnType<typeof openBrowser>) {
  const google = createGoogle();
  setFetchResponder(google.answer);
  const toGoogle = await ask("/api/account", {
    method: "POST",
    headers: { origin: ORIGIN },
    body: new URLSearchParams({ action: "sign-in" }),
  });
  const back = await ask(google.choose(toGoogle.headers.get("location") ?? "", ZOE));
  assert.equal(back.headers.get("location"), "/api/account/arrived");
  assert.equal((await ask("/api/account/arrived")).headers.get("location"), "/");
}

test("the opening says whose account is open and who gets what is sent to an AI", async () => {
  const restoreWarnings = quietServerWarnings();
  let restoreEnvironment = withEnvironment({});
  try {
    const browser = openBrowser();
    const first = await browser.ask("/api/opening");
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("cache-control"), "no-store");
    assert.deepEqual(await first.json(), { account: NOBODY, aiReceivers: [] });
    // The planner's first load makes the browser an owner. Two answers that did would make it two.
    assert.deepEqual(first.headers.getSetCookie(), []);

    restoreEnvironment();
    restoreEnvironment = withEnvironment({
      ...GOOGLE_SETTINGS,
      AI_FALLBACK_PROVIDER: "openrouter",
      ANTHROPIC_API_KEY: "sk-ant-test",
      OPENROUTER_API_KEY: "sk-or-test",
    });
    await signIn(browser);
    assert.deepEqual(await (await browser.ask("/api/opening")).json(), {
      account: { browserPlans: {}, canSignIn: true, email: ZOE.email },
      aiReceivers: ["claude", "openrouter"],
    });
  } finally {
    setFetchResponder(null);
    restoreEnvironment();
    restoreWarnings();
  }
});

test("the page holds nothing about who opens it or how the server is set up", async () => {
  const restoreWarnings = quietServerWarnings();
  let restoreEnvironment = withEnvironment({});
  try {
    const unknown = await (await openBrowser({}).ask("/")).text();
    restoreEnvironment();
    restoreEnvironment = withEnvironment({ ...GOOGLE_SETTINGS, ANTHROPIC_API_KEY: "sk-ant-test" });
    const student = openBrowser();
    await signIn(student);
    assert.equal(await (await student.ask("/")).text(), unknown);
  } finally {
    setFetchResponder(null);
    restoreEnvironment();
    restoreWarnings();
  }
});
