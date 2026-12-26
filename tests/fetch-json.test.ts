import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { fetchJson } from "../lib/loadlens/fetch-json.ts";
import { stubFetch } from "./helpers/provider-harness.ts";

const NEVER = { signals: [], timeoutMs: 60_000 };

/** An answer that stops after its first bytes. Aborting the request breaks it off, as in a browser. */
function stalledAnswer(signal: AbortSignal | null) {
  return new Response(new ReadableStream({
    start(body) {
      body.enqueue(new TextEncoder().encode('{"plan":'));
      signal?.addEventListener("abort", () => body.error(signal.reason));
    },
  }));
}

test("an answer comes with its JSON, and with whether the server refused", async () => {
  const fetchStub = stubFetch((_call, index) =>
    Response.json({ index }, { status: index === 0 ? 200 : 403 }));
  try {
    assert.deepEqual(await fetchJson("/api", {}, NEVER), { body: { index: 0 }, ok: true });
    assert.deepEqual(await fetchJson("/api", {}, NEVER), { body: { index: 1 }, ok: false });
  } finally {
    fetchStub.restore();
  }
});

test("a signal that outlives the request is let go", async () => {
  const fetchStub = stubFetch(() => Response.json({}));
  try {
    const { signal } = new AbortController();
    await fetchJson("/api", {}, { signals: [signal], timeoutMs: 60_000 });
    assert.deepEqual(getEventListeners(signal, "abort"), []);
  } finally {
    fetchStub.restore();
  }
});

test("an answer that stops halfway is given up at the time limit", { timeout: 5_000 }, async () => {
  const fetchStub = stubFetch(({ signal }) => stalledAnswer(signal));
  try {
    await assert.rejects(fetchJson("/api", {}, { signals: [], timeoutMs: 20 }), { name: "AbortError" });
  } finally {
    fetchStub.restore();
  }
});

test("each signal ends the request, also one that has aborted before", { timeout: 5_000 }, async () => {
  const fetchStub = stubFetch(({ signal }) => {
    signal?.throwIfAborted();
    return stalledAnswer(signal);
  });
  try {
    for (const which of [0, 1]) {
      const controllers = [new AbortController(), new AbortController()];
      const signals = controllers.map(({ signal }) => signal);
      const answer = fetchJson("/api", {}, { signals, timeoutMs: 60_000 });
      setTimeout(() => controllers[which].abort(), 10);
      await assert.rejects(answer, { name: "AbortError" }, `signal ${which}`);
    }
    await assert.rejects(
      fetchJson("/api", {}, { signals: [AbortSignal.abort()], timeoutMs: 60_000 }),
      { name: "AbortError" },
    );
  } finally {
    fetchStub.restore();
  }
});
