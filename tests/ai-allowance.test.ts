import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_DAILY_REQUESTS_DEFAULT,
  AI_DAILY_REQUESTS_TOTAL_DEFAULT,
  appDailyAiRequestLimit,
  dailyAiRequestLimit,
  spendAppDailyAiRequest,
  spendDailyAiRequest,
} from "../lib/server/ai-allowance.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";

const MORNING = new Date("2026-09-15T08:00:00Z");
const LATE = new Date("2026-09-15T23:59:59Z");
const NEXT_DAY = new Date("2026-09-16T00:00:00Z");

function storedCount(database: ReturnType<typeof createFakeD1>, ownerId: string, day: string) {
  const row = database.sqlite
    .prepare("SELECT requests FROM ai_usage WHERE owner_id = ? AND day = ?")
    .get(ownerId, day) as { requests: number } | undefined;
  return row?.requests ?? 0;
}

async function spend(
  database: ReturnType<typeof createFakeD1>,
  ownerId: string,
  now: Date,
  limit = "3",
) {
  return spendDailyAiRequest(ownerId, {
    d1: database,
    env: { AI_DAILY_REQUESTS_PER_OWNER: limit },
    now,
  });
}

test("each owner may make the daily number of AI requests, and the next one is refused", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    assert.equal(await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING), null);
  }
  const refusal = await spend(database, "owner-aaaaaaaaaaaaaaaa", LATE);
  assert.ok(refusal);
  assert.equal(refusal.status, 429);
  assert.equal(storedCount(database, "owner-aaaaaaaaaaaaaaaa", "2026-09-15"), 3);
});

test("a refused request does not raise the count", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 6; request += 1) {
    await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING);
  }
  assert.equal(storedCount(database, "owner-aaaaaaaaaaaaaaaa", "2026-09-15"), 3);
});

test("another owner keeps its own allowance", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING);
  }
  assert.equal(await spend(database, "owner-bbbbbbbbbbbbbbbb", MORNING), null);
});

test("the allowance starts again on the next UTC day", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING);
  }
  assert.ok(await spend(database, "owner-aaaaaaaaaaaaaaaa", LATE));
  assert.equal(await spend(database, "owner-aaaaaaaaaaaaaaaa", NEXT_DAY), null);
  assert.equal(storedCount(database, "owner-aaaaaaaaaaaaaaaa", "2026-09-16"), 1);
});

test("the refusal says when AI comes back and that the local planner still works", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING);
  }
  const refusal = await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING);
  assert.ok(refusal);
  const body = await refusal.json() as Record<string, unknown>;
  assert.equal(body.type, "error");
  assert.equal(body.code, "daily_ai_limit");
  assert.equal(body.retryable, false);
  assert.equal(body.resetAt, "2026-09-16T00:00:00.000Z");
  assert.match(String(body.message), /local planner still works/);
  assert.equal(refusal.headers.get("retry-after"), String(16 * 60 * 60));
  assert.equal(refusal.headers.get("cache-control"), "no-store");
});

test("the daily limit comes from AI_DAILY_REQUESTS_PER_OWNER", () => {
  assert.equal(dailyAiRequestLimit({}), AI_DAILY_REQUESTS_DEFAULT);
  assert.equal(dailyAiRequestLimit({ AI_DAILY_REQUESTS_PER_OWNER: "12" }), 12);
  assert.equal(dailyAiRequestLimit({ AI_DAILY_REQUESTS_PER_OWNER: " 7 " }), 7);
  for (const unusable of ["", "0", "-3", "2.5", "ten", "1e3"]) {
    assert.equal(
      dailyAiRequestLimit({ AI_DAILY_REQUESTS_PER_OWNER: unusable }),
      AI_DAILY_REQUESTS_DEFAULT,
      unusable,
    );
  }
});

test("without a database the AI request is refused, not let through uncounted", async () => {
  const refusal = await spendDailyAiRequest("owner-aaaaaaaaaaaaaaaa", {
    d1: undefined,
    env: {},
    now: MORNING,
  });
  assert.ok(refusal);
  assert.equal(refusal.status, 503);
  assert.equal((await refusal.json() as Record<string, unknown>).code, "ai_limit_unavailable");
});

test("a storage error refuses the AI request, not let through uncounted", async () => {
  const broken = {
    prepare() {
      throw new Error("D1_ERROR: database is locked");
    },
  };
  const warnings: unknown[] = [];
  const refusal = await spendDailyAiRequest("owner-aaaaaaaaaaaaaaaa", {
    d1: broken,
    env: {},
    now: MORNING,
    warn: (...details) => warnings.push(details),
  });
  assert.ok(refusal);
  assert.equal(refusal.status, 503);
  const body = await refusal.json() as Record<string, unknown>;
  assert.equal(body.code, "ai_limit_unavailable");
  assert.doesNotMatch(JSON.stringify(body), /D1_ERROR|locked/);
  assert.equal(warnings.length, 1);
});

// The whole app's daily AI budget (H17): one count per UTC day for every
// browser together, checked after the limits for one address and one browser.

function storedAppCount(database: ReturnType<typeof createFakeD1>, day: string) {
  const row = database.sqlite
    .prepare("SELECT requests FROM ai_budget WHERE day = ?")
    .get(day) as { requests: number } | undefined;
  return row?.requests ?? 0;
}

async function spendApp(database: ReturnType<typeof createFakeD1>, now: Date, limit = "3") {
  return spendAppDailyAiRequest({ d1: database, env: { AI_DAILY_REQUESTS_TOTAL: limit }, now });
}

test("the whole app may make the daily number of AI requests, and the next one is refused for everyone", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    assert.equal(await spendApp(database, MORNING), null);
  }
  const refusal = await spendApp(database, MORNING);
  assert.ok(refusal);
  assert.equal(refusal.status, 503);
  const body = await refusal.json() as Record<string, unknown>;
  assert.equal(body.type, "error");
  assert.equal(body.code, "app_daily_ai_limit");
  assert.equal(body.retryable, false);
  assert.equal(body.resetAt, "2026-09-16T00:00:00.000Z");
  assert.match(String(body.message), /local planner still works/);
  assert.equal(refusal.headers.get("retry-after"), String(16 * 60 * 60));
  assert.equal(refusal.headers.get("cache-control"), "no-store");
});

test("refused requests do not raise the whole app's count", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 6; request += 1) {
    await spendApp(database, MORNING);
  }
  assert.equal(storedAppCount(database, "2026-09-15"), 3);
});

test("the whole app's budget starts again on the next UTC day", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    await spendApp(database, MORNING);
  }
  assert.ok(await spendApp(database, LATE));
  assert.equal(await spendApp(database, NEXT_DAY), null);
  assert.equal(storedAppCount(database, "2026-09-16"), 1);
});

test("the whole app's limit comes from AI_DAILY_REQUESTS_TOTAL", () => {
  assert.equal(appDailyAiRequestLimit({}), AI_DAILY_REQUESTS_TOTAL_DEFAULT);
  assert.equal(appDailyAiRequestLimit({ AI_DAILY_REQUESTS_TOTAL: "400" }), 400);
  for (const unusable of ["", "0", "-3", "2.5", "lots"]) {
    assert.equal(
      appDailyAiRequestLimit({ AI_DAILY_REQUESTS_TOTAL: unusable }),
      AI_DAILY_REQUESTS_TOTAL_DEFAULT,
      unusable,
    );
  }
});

test("without a database the whole app's budget refuses the AI request", async () => {
  const refusal = await spendAppDailyAiRequest({ d1: undefined, env: {}, now: MORNING, warn: () => {} });
  assert.equal(refusal?.status, 503);
  assert.equal((await refusal?.json() as Record<string, unknown>).code, "ai_limit_unavailable");
});

// The tables come only from the migrations in drizzle/ (H11).

test("the allowance and the daily budget use the migrated tables and create none", async () => {
  const database = createFakeD1();
  assert.equal(await spend(database, "owner-aaaaaaaaaaaaaaaa", MORNING), null);
  assert.equal(await spendApp(database, MORNING), null);
  assert.deepEqual(database.statements.filter((sql) => /CREATE\s+TABLE/i.test(sql)), []);
});

test("a database without the migrations refuses the request and logs how to apply them", async () => {
  const warnings: string[] = [];
  const options = {
    d1: createFakeD1({ migrated: false }),
    env: {},
    now: MORNING,
    warn: (message: string) => {
      warnings.push(message);
    },
  };
  const refusals = [
    await spendDailyAiRequest("owner-aaaaaaaaaaaaaaaa", options),
    await spendAppDailyAiRequest(options),
  ];
  for (const refusal of refusals) {
    assert.equal(refusal?.status, 503);
    assert.equal((await refusal?.json() as Record<string, unknown>).code, "ai_limit_unavailable");
  }
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /^AI allowance check failed: the database has no ai_usage table\. Apply the migrations in drizzle\//);
  assert.match(warnings[1], /^AI daily budget check failed: the database has no ai_budget table\. Apply the migrations in drizzle\//);
});
