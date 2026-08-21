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

test("server-renders the LoadLens planning workspace", async () => {
  const response = await request();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>LoadLens — Student capacity planner<\/title>/i);
  assert.match(html, /Is this week actually doable\?/i);
  assert.match(html, /Your capacity map/i);
  assert.match(html, /Estimate needed/i);
  assert.match(html, /Estimated hours/i);
  assert.match(html, /Preparing Claude proposal/i);
  assert.match(html, /How does this plan fit your week\?/i);
  assert.match(html, /Weekly breathing room/i);
  assert.match(html, /Workload balance gap/i);
  assert.match(html, /Work rhythm/i);
  assert.match(html, /Planning method/i);
  assert.match(html, /Claude \+ validation/i);
  assert.match(html, /Local scheduler/i);
  assert.match(html, /Local works without AI/i);
  assert.doesNotMatch(html, /weekly-sleep-target|Rhythm target/i);
  assert.match(html, />6 AM</i);
  assert.match(html, />12 AM</i);
  assert.match(html, />Lunch</i);
  assert.match(html, /Loading saved data/i);
  assert.match(html, /Course planner/i);
  assert.match(html, /Workload heatmap/i);
  assert.match(html, /Try another plan/i);
  assert.match(html, /\+ Add task/i);
  assert.match(html, /Click an open half-hour space to add a flexible task/i);
  assert.match(html, /Add a flexible task on Monday at 8:00 AM/i);
  assert.match(html, /Review this schedule/i);
  assert.match(html, /Save schedule/i);
  assert.match(html, /does not register courses or update Canvas/i);
  assert.doesNotMatch(html, /Accept proposed plan/i);
  assert.match(html, /Ask LoadLens/i);
  assert.match(html, /data-testid="weekly-contextual-coach-card"/i);
  assert.match(
    html,
    /(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) is carrying the week\./i,
  );
  assert.match(html, /Click to edit/i);
  assert.match(html, /Sample data/i);
  assert.doesNotMatch(html, /Interface preview: example responses only/i);
  assert.doesNotMatch(html, /Add surprise meeting|surprise-meeting-toggle/i);
  assert.doesNotMatch(html, /Explain with Claude/i);
  assert.doesNotMatch(html, /<option value="180">3 hours<\/option>/i);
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

  const explanationResponse = await request("/api/claude/explanation", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      facts: {
        feasibility: "feasible",
        capacityReservePercent: 20,
        metrics: {
          scheduledMinutes: 120,
          unscheduledMustMinutes: 0,
          unscheduledShouldMinutes: 0,
          unscheduledCouldMinutes: 0,
          reserveConsumedMinutes: 0,
          softPreferenceViolations: 0,
        },
        issueCodes: [],
        unscheduled: [],
      },
    }),
  });
  assert.equal(explanationResponse.status, 503);
  assert.equal((await explanationResponse.json()).code, "claude_unavailable");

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
