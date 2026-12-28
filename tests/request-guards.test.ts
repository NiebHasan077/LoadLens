import assert from "node:assert/strict";
import test from "node:test";
import { LONGEST_SYLLABUS } from "../lib/loadlens/syllabus.ts";
import { crossSiteRefusal, readBodyText, REQUEST_BODY_LIMITS } from "../lib/server/request-guards.ts";
import { brokenUpload } from "./helpers/broken-upload.ts";

// H9: the AI routes take requests only from LoadLens's own pages, and every
// route reads at most a measured number of bytes of a request body.

function post(origin: string | null, url = "https://loadlens.example/api/claude/coach") {
  return new Request(url, {
    method: "POST",
    headers: origin === null ? {} : { origin },
    body: "{}",
  });
}

test("a request from the app's own origin, or with no Origin, is not refused", () => {
  assert.equal(crossSiteRefusal(post("https://loadlens.example")), null);
  assert.equal(crossSiteRefusal(post(null)), null);
  assert.equal(crossSiteRefusal(post("http://localhost:3000", "http://localhost:3000/api/claude/coach")), null);
});

test("a request a browser sent from another site is refused with 403", async () => {
  for (const origin of [
    "https://elsewhere.example",
    "http://loadlens.example",
    "https://loadlens.example:8443",
    "https://student.loadlens.example",
    "null",
  ]) {
    const refusal = crossSiteRefusal(post(origin));
    assert.ok(refusal, origin);
    assert.equal(refusal.status, 403, origin);
    assert.equal(refusal.headers.get("cache-control"), "no-store");
    const body = await refusal.json() as Record<string, unknown>;
    assert.equal(body.type, "error");
    assert.equal(body.code, "cross_site_request");
    assert.equal(body.retryable, false);
  }
});

function streamOf(chunks: Uint8Array[], pulled: { count: number }) {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled.count += 1;
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
  });
}

const TOO_LARGE = "This is too much for LoadLens.";

/** The refusal in place of the body: its status, its code and what the student reads. */
async function refusalOf(body: string | Response) {
  assert.ok(body instanceof Response);
  assert.equal(body.headers.get("cache-control"), "no-store");
  const { code, message, retryable, type } = await body.json() as Record<string, unknown>;
  assert.equal(type, "error");
  return { status: body.status, code, message, retryable };
}

const tooLarge = { status: 413, code: "request_too_large", message: TOO_LARGE, retryable: false };

test("a body within the limit is read whole, even when a character spans two chunks", async () => {
  const bytes = new TextEncoder().encode('{"text":"café ✓"}');
  const split = bytes.indexOf(0xc3) + 1; // inside the two bytes of "é"
  const pulled = { count: 0 };
  const request = new Request("https://loadlens.example/api/claude/task-draft", {
    method: "POST",
    body: streamOf([bytes.slice(0, split), bytes.slice(split)], pulled),
    duplex: "half",
  } as RequestInit);
  assert.equal(await readBodyText(request, 1_000, TOO_LARGE), '{"text":"café ✓"}');
});

test("a body over the limit is refused without reading it all", async () => {
  const chunk = new Uint8Array(1_000).fill(0x61);
  const pulled = { count: 0 };
  const request = new Request("https://loadlens.example/api/claude/coach", {
    method: "POST",
    body: streamOf(Array.from({ length: 100 }, () => chunk), pulled),
    duplex: "half",
  } as RequestInit);
  assert.deepEqual(await refusalOf(await readBodyText(request, 5_000, TOO_LARGE)), tooLarge);
  assert.ok(pulled.count <= 8, `read ${pulled.count} chunks of a 100-chunk body`);
});

test("a body that breaks off on its way is refused, and never taken for a short one", async () => {
  const request = new Request("https://loadlens.example/api/claude/coach", {
    method: "POST",
    ...brokenUpload("{}"),
  });
  assert.deepEqual(await refusalOf(await readBodyText(request, 5_000, TOO_LARGE)), {
    status: 400,
    code: "request_incomplete",
    message: "The request did not arrive in full. Try again.",
    retryable: true,
  });
});

test("a request without a body has an empty one", async () => {
  const request = new Request("https://loadlens.example/api/planner-state", { method: "DELETE" });
  assert.equal(await readBodyText(request, 5_000, TOO_LARGE), "");
});

test("a declared Content-Length over the limit is refused before reading", async () => {
  const request = new Request("https://loadlens.example/api/claude/coach", {
    method: "POST",
    headers: { "content-length": "999999" },
    body: "{}",
  });
  assert.deepEqual(await refusalOf(await readBodyText(request, 5_000, TOO_LARGE)), tooLarge);
  assert.equal(request.bodyUsed, false);
});

test("the limits fit the measured requests with room to spare", () => {
  // Measured with the demo week, the longest chat the Coach accepts, and the
  // fullest weeks (fullest-week.test.ts); see the comments in request-guards.ts.
  assert.ok(REQUEST_BODY_LIMITS.coach >= 139_222 && REQUEST_BODY_LIMITS.coach < 200_000);
  assert.ok(REQUEST_BODY_LIMITS.plannerState >= 588_500 && REQUEST_BODY_LIMITS.plannerState < 700_000);
  assert.ok(REQUEST_BODY_LIMITS.schedule >= 115_050 && REQUEST_BODY_LIMITS.schedule < 200_000);
  assert.ok(REQUEST_BODY_LIMITS.taskDraft >= 4_500);
  assert.ok(REQUEST_BODY_LIMITS.syllabus >= 3 * LONGEST_SYLLABUS);
});
