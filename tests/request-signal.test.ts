import assert from "node:assert/strict";
import test from "node:test";
import {
  incomingRequestSignal,
  runWithIncomingRequest,
} from "../lib/server/request-signal.ts";
import { collectGarbage } from "./helpers/gc.ts";

function postWith(signal: AbortSignal) {
  return new Request("http://localhost/api/claude/coach", {
    method: "POST",
    body: "{}",
    signal,
  });
}

test("outside the worker's context a route uses its own request's signal", () => {
  const request = postWith(new AbortController().signal);
  assert.equal(incomingRequestSignal(request), request.signal);
});

test("inside the worker's context a route uses the signal of the request the worker received", async () => {
  const incoming = postWith(new AbortController().signal);
  const copy = incoming.clone();
  const signal = await runWithIncomingRequest(incoming, async () => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    return incomingRequestSignal(copy);
  });
  assert.equal(signal, incoming.signal);
});

test("overlapping requests each keep their own signal", async () => {
  const first = postWith(new AbortController().signal);
  const second = postWith(new AbortController().signal);
  const seen = await Promise.all([
    runWithIncomingRequest(first, async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return incomingRequestSignal(first.clone());
    }),
    runWithIncomingRequest(second, async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      return incomingRequestSignal(second.clone());
    }),
  ]);
  assert.equal(seen[0], first.signal);
  assert.equal(seen[1], second.signal);
});

test("the signal a route reads still aborts after a garbage collection", async () => {
  const controller = new AbortController();
  const aborted = await runWithIncomingRequest(postWith(controller.signal), async () => {
    // The route only ever holds the framework's copy of the request.
    const signal = incomingRequestSignal(new Request("http://localhost/"));
    collectGarbage();
    await new Promise((resolve) => setTimeout(resolve, 10));
    collectGarbage();
    controller.abort();
    return signal.aborted;
  });
  assert.equal(aborted, true);
});
