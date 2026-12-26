import assert from "node:assert/strict";
import test from "node:test";

async function request(path = "/", init) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request(`http://localhost${path}`, init ?? {
      headers: { accept: "text/html" },
    }),
    {
      ASSETS: {
        fetch: async () => new Response("Not found", { status: 404 }),
      },
    },
    {
      waitUntil() {},
      passThroughOnException() {},
    },
  );
}

test("server-renders the page around a week that only the browser can know", async () => {
  const response = await request();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>LoadLens — Student capacity planner<\/title>/i);
  assert.match(html, /Is this week actually doable\?/i);
  assert.match(html, /Opening your week…/i);
  assert.match(html, /Loading saved data/i);
  assert.match(html, /Weekly planner/i);
  assert.match(html, /Course planner/i);
  // The server knows neither the student's date and time zone nor, yet,
  // whether a week is saved, so it shows none.
  assert.doesNotMatch(html, /Your capacity map|day-track|Sample data|Load demo week/i);
  assert.doesNotMatch(html, /September|America\/Chicago|Groceries/i);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/i);
});

test("Claude routes fail safely when the server key is absent", async () => {
  const taskResponse = await request("/api/claude/task-draft", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      text: "Study for three hours before Thursday. This is a must-do task.",
      context: {
        timezone: "America/Chicago",
        horizonStartAt: "2026-09-14T08:00:00-05:00",
        horizonEndAt: "2026-09-20T21:00:00-05:00",
      },
    }),
  });
  assert.equal(taskResponse.status, 503);
  assert.equal((await taskResponse.json()).code, "claude_unavailable");

  // The explanation route was removed. Its path must not answer as an AI route.
  const explanationResponse = await request("/api/claude/explanation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ facts: {} }),
  });
  assert.equal(explanationResponse.status, 404);

  const proposalResponse = await request("/api/claude/plan-proposal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ input: {
      fixedEvents: [],
      tasks: [],
      availability: [],
      settings: {
        timezone: "America/Chicago",
        horizonStartAt: "2026-09-14T08:00:00-05:00",
        horizonEndAt: "2026-09-20T21:00:00-05:00",
        capacityReservePercent: 20,
        defaultTravelBufferMinutes: 30,
        workRhythm: "flexible",
      },
    } }),
  });
  assert.equal(proposalResponse.status, 503);
  assert.equal((await proposalResponse.json()).code, "claude_unavailable");

  const coachResponse = await request("/api/claude/coach", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      planner: "courses",
      message: "What is my busiest day?",
      recentMessages: [],
      selectedTarget: null,
      state: { selectedCourses: [], commitments: [] },
    }),
  });
  assert.equal(coachResponse.status, 503);
  const coachError = await coachResponse.json();
  assert.equal(coachError.type, "error");
  assert.equal(coachError.code, "claude_unavailable");
  assert.equal(coachResponse.headers.get("cache-control"), "no-store");
});
