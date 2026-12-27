import assert from "node:assert/strict";
import test from "node:test";
import { askBuiltSite } from "./helpers/built-site.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { GOOGLE_SETTINGS } from "./helpers/google.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";

// Cloudflare sets up Node's `process` when a worker first uses it. That takes more
// computing time than the rest of the first answer, and the free plan has little. So
// the settings come from what the worker gets with each request (loadLensSettings).
// Some code runs for the first request alone, so this test has a file, and with it a
// server, of its own. Run `pnpm build` first.

/** Does the work, and tells where the built worker used `process` meanwhile. */
async function usesOfProcess(work: () => Promise<void>) {
  const uses: string[] = [];
  const { process } = globalThis;
  const asItWas = Object.getOwnPropertyDescriptor(globalThis, "process") ?? assert.fail("Node has a process");
  Object.defineProperty(globalThis, "process", {
    configurable: true,
    get() {
      const user = new Error().stack?.split("\n")[2] ?? "";
      if (user.includes("/dist/server/")) uses.push(user.trim());
      return process;
    },
  });
  try {
    await work();
  } finally {
    Object.defineProperty(globalThis, "process", asItWas);
  }
  return uses;
}

test("a page that opens gets its answers without the worker using Node's process", async () => {
  const restoreEnvironment = withEnvironment({
    ...GOOGLE_SETTINGS,
    ANTHROPIC_API_KEY: "sk-ant-test",
    CANVAS_LINK_KEY: Buffer.alloc(32, 7).toString("base64"),
  });
  const database = createFakeD1();
  const answer = async (path: string) => {
    const response = await askBuiltSite(new Request(`http://localhost${path}`), { DB: database });
    assert.equal(response.status, 200, path);
    return await response.json() as Record<string, unknown>;
  };
  try {
    assert.deepEqual(await usesOfProcess(async () => {
      const { account, aiReceivers } = await answer("/api/opening");
      assert.deepEqual(account, { browserPlans: {}, canSignIn: true, email: null });
      assert.deepEqual(aiReceivers, ["claude"]);
      assert.equal((await answer("/api/planner-state?scope=weekly")).state, null);
      assert.equal((await answer("/api/canvas-feed")).canConnect, true);
    }), []);
  } finally {
    restoreEnvironment();
  }
});
