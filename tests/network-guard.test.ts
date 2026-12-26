import assert from "node:assert/strict";
import test from "node:test";

// This file does not import the guard itself: the test scripts preload
// `tests/helpers/network-guard.ts` with `--import`, so every test process
// starts with it (H16). The `.invalid` address can never resolve, so even a
// broken guard sends nothing anywhere.

const NOWHERE = "https://network-guard.invalid/v1/messages";
const BLOCKED = /Network access is blocked in tests/;

function post() {
  return { method: "POST", body: JSON.stringify({ model: "test" }) };
}

test("a test process starts with fetch refusing every call", async () => {
  await assert.rejects(fetch(NOWHERE, post()), BLOCKED);
});

test("a provider stub answers while it is active, and the guard refuses again after restore", async () => {
  const { stubFetch } = await import("./helpers/provider-harness.ts");
  const stub = stubFetch(() => new Response("stubbed"));
  try {
    assert.equal(await (await fetch(NOWHERE, post())).text(), "stubbed");
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, NOWHERE);
  } finally {
    stub.restore();
  }
  await assert.rejects(fetch(NOWHERE, post()), BLOCKED);
});

test("a nested stub hands back to the outer one", async () => {
  const { stubFetch } = await import("./helpers/provider-harness.ts");
  const outer = stubFetch(() => new Response("outer"));
  try {
    const inner = stubFetch(() => new Response("inner"));
    try {
      assert.equal(await (await fetch(NOWHERE, post())).text(), "inner");
    } finally {
      inner.restore();
    }
    assert.equal(await (await fetch(NOWHERE, post())).text(), "outer");
    assert.equal(outer.calls.length, 1);
  } finally {
    outer.restore();
  }
});

test("code that kept the fetch it found at load time still reaches the active stub", async () => {
  // vinext keeps the fetch it finds when the worker loads and wraps it later.
  const keptAtLoad = globalThis.fetch;
  const { stubFetch } = await import("./helpers/provider-harness.ts");
  const stub = stubFetch(() => new Response("stubbed"));
  try {
    assert.equal(await (await keptAtLoad(NOWHERE, post())).text(), "stubbed");
  } finally {
    stub.restore();
  }
  await assert.rejects(keptAtLoad(NOWHERE, post()), BLOCKED);
});
