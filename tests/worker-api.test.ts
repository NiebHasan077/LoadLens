import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { inspect } from "node:util";
import { answerApi, type Route } from "../worker/api.ts";

// How the worker finds the answer to a request of the page. The files that
// answer in the built worker are asked in tests/rendered-router.test.mts.

const TITLE = "Appointment with my doctor";

const ROUTES: Record<string, Route> = {
  "../app/api/opening/route.ts": {
    GET: (request) => Response.json({ asked: request.url }),
  },
  "../app/api/claude/coach/route.ts": {
    // Its second line looks like one that says where the error came from.
    POST: async () => { throw new RangeError(`"${TITLE}" does not fit\n    at my doctor`); },
    PUT: () => { throw TITLE; },
  },
};

function ask(path: string, method = "GET") {
  return answerApi(new Request(`https://loadlens.example${path}`, { method }), ROUTES);
}

/** What the server's log would show, as Cloudflare writes it out. */
function listen(t: TestContext) {
  const { mock } = t.mock.method(console, "error", () => {});
  return () => mock.calls.map((call) => call.arguments.map((part) => inspect(part, { depth: 5 })).join(" "));
}

test("api: the file at an address answers it", async () => {
  const answer = await ask("/api/opening?now=1");
  assert.equal(answer.status, 200);
  assert.deepEqual(await answer.json(), { asked: "https://loadlens.example/api/opening?now=1" });
});

test("api: an address without a file is refused", async () => {
  for (const path of ["/api", "/api/", "/api/opening/", "/api/opening/route.ts", "/api/claude", "/api/Opening"]) {
    const answer = await ask(path);
    assert.equal(answer.status, 404, path);
    assert.equal((await answer.json() as { code: string }).code, "not_found", path);
  }
});

test("api: a request in a way that the file does not take is told which ones there are", async () => {
  const answer = await ask("/api/claude/coach");
  assert.equal(answer.status, 405);
  assert.equal(answer.headers.get("allow"), "POST, PUT");
  assert.equal((await answer.json() as { code: string }).code, "method_not_allowed");
});

test("api: an error that nobody foresaw gets a plain answer, and the log says where it happened without the student's words", async (t) => {
  const log = listen(t);
  for (const method of ["POST", "PUT"]) {
    const answer = await ask("/api/claude/coach", method);
    assert.equal(answer.status, 500);
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.deepEqual(await answer.json(), {
      type: "error",
      code: "failed",
      message: "LoadLens could not answer. Try again.",
      retryable: true,
    });
  }
  const [thrown, words] = log();
  assert.match(thrown, /An answer failed/);
  assert.match(thrown, /RangeError/);
  assert.match(thrown, /worker-api\.test\.ts/);
  assert.match(words, /An answer failed/);
  assert.doesNotMatch(thrown + words, /doctor/);
});
