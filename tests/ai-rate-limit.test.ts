import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_REQUESTS_PER_MINUTE_DEFAULT,
  aiRequestsPerMinute,
  clientAddressKey,
  limitAiRequestRate,
} from "../lib/server/ai-rate-limit.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";

type FakeD1 = ReturnType<typeof createFakeD1>;

const START = new Date("2026-09-15T08:00:05Z");
const SAME_MINUTE = new Date("2026-09-15T08:00:50Z");
const NEXT_MINUTE = new Date("2026-09-15T08:01:00Z");

/** An AI request as Cloudflare passes it on, from `address` when one is given. */
function fromAddress(address?: string) {
  return new Request("https://loadlens.example/api/claude/coach", {
    method: "POST",
    headers: address === undefined ? {} : { "cf-connecting-ip": address },
  });
}

async function attempt(database: FakeD1, address: string, now: Date, limit = "3") {
  return limitAiRequestRate(fromAddress(address), {
    d1: database,
    env: { AI_REQUESTS_PER_MINUTE_PER_ADDRESS: limit },
    now,
  });
}

test("a burst from one address is refused with 429 once it passes the limit for the minute", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    assert.equal(await attempt(database, "203.0.113.7", START), null);
  }
  const refusal = await attempt(database, "203.0.113.7", SAME_MINUTE);
  assert.ok(refusal);
  assert.equal(refusal.status, 429);
  const body = await refusal.json() as Record<string, unknown>;
  assert.equal(body.type, "error");
  assert.equal(body.code, "rate_limited");
  assert.equal(body.retryable, true);
  assert.match(String(body.message), /local planner still works/);
  assert.equal(refusal.headers.get("retry-after"), "10");
  assert.equal(refusal.headers.get("cache-control"), "no-store");
});

test("the address may send again in the next minute", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 4; request += 1) {
    await attempt(database, "203.0.113.7", START);
  }
  assert.equal(await attempt(database, "203.0.113.7", NEXT_MINUTE), null);
  assert.equal(await attempt(database, "203.0.113.7", NEXT_MINUTE), null);
});

test("refused requests do not stretch the limit", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 10; request += 1) {
    await attempt(database, "203.0.113.7", START);
  }
  const row = database.sqlite
    .prepare("SELECT requests FROM ai_rate WHERE address = ?")
    .get("203.0.113.7") as { requests: number };
  assert.equal(row.requests, 3);
});

test("a request stamped with an earlier minute counts toward the stored minute", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 3; request += 1) {
    assert.equal(await attempt(database, "203.0.113.7", NEXT_MINUTE), null);
  }
  assert.equal((await attempt(database, "203.0.113.7", START))?.status, 429);
  const row = database.sqlite
    .prepare("SELECT window_start, requests FROM ai_rate WHERE address = ?")
    .get("203.0.113.7") as { window_start: string; requests: number };
  assert.deepEqual({ ...row }, { window_start: "2026-09-15T08:01", requests: 3 });
});

test("another address keeps its own limit", async () => {
  const database = createFakeD1();
  for (let request = 1; request <= 4; request += 1) {
    await attempt(database, "203.0.113.7", START);
  }
  assert.equal(await attempt(database, "198.51.100.20", START), null);
});

test("IPv6 addresses in one /64 network share a limit", async () => {
  const database = createFakeD1();
  for (const address of ["2001:db8:aa:1::1", "2001:db8:aa:1::2", "2001:0db8:00aa:0001:ffff::9"]) {
    assert.equal(await attempt(database, address, START), null);
  }
  assert.ok(await attempt(database, "2001:db8:aa:1:1234:5678:9abc:def0", START));
  assert.equal(await attempt(database, "2001:db8:aa:2::1", START), null);
});

test("the client address comes from CF-Connecting-IP, reduced to the network that owns it", () => {
  assert.equal(clientAddressKey(fromAddress("203.0.113.7")), "203.0.113.7");
  assert.equal(clientAddressKey(fromAddress(" 203.0.113.7 ")), "203.0.113.7");
  assert.equal(clientAddressKey(fromAddress("::ffff:203.0.113.7")), "203.0.113.7");
  assert.equal(clientAddressKey(fromAddress("2001:DB8:AA:1::1")), "2001:db8:aa:1::/64");
  assert.equal(clientAddressKey(fromAddress("::1")), "0:0:0:0::/64");
  assert.equal(clientAddressKey(fromAddress()), "unknown");
  assert.equal(clientAddressKey(fromAddress("not an address")), "unknown");
  assert.equal(clientAddressKey(fromAddress("1.2.3.4.5")), "unknown");
});

test("requests without a usable client address share one limit", async () => {
  const database = createFakeD1();
  const limitFor = (address?: string) =>
    limitAiRequestRate(fromAddress(address), {
      d1: database,
      env: { AI_REQUESTS_PER_MINUTE_PER_ADDRESS: "3" },
      now: START,
    });
  for (let request = 1; request <= 3; request += 1) {
    assert.equal(await limitFor(), null);
  }
  assert.equal((await limitFor("not an address"))?.status, 429);
});

test("a request without a client address is logged, because all such requests share one count", async () => {
  const database = createFakeD1();
  const warnings: string[] = [];
  const options = {
    d1: database,
    env: {},
    now: START,
    warn: (message: string) => {
      warnings.push(message);
    },
  };
  assert.equal(await limitAiRequestRate(fromAddress(), options), null);
  assert.equal(await limitAiRequestRate(fromAddress("203.0.113.7"), options), null);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /no client address/);
});

test("the limit comes from AI_REQUESTS_PER_MINUTE_PER_ADDRESS", () => {
  assert.equal(aiRequestsPerMinute({}), AI_REQUESTS_PER_MINUTE_DEFAULT);
  assert.equal(aiRequestsPerMinute({ AI_REQUESTS_PER_MINUTE_PER_ADDRESS: "25" }), 25);
  for (const unusable of ["", "0", "-1", "1.5", "lots"]) {
    assert.equal(
      aiRequestsPerMinute({ AI_REQUESTS_PER_MINUTE_PER_ADDRESS: unusable }),
      AI_REQUESTS_PER_MINUTE_DEFAULT,
      unusable,
    );
  }
});

test("without a database, or on a storage error, the AI request is refused", async () => {
  const missing = await limitAiRequestRate(fromAddress("203.0.113.7"), {
    d1: undefined,
    env: {},
    now: START,
    warn: () => {},
  });
  assert.equal(missing?.status, 503);
  assert.equal((await missing?.json() as Record<string, unknown>).code, "ai_limit_unavailable");
  const broken = await limitAiRequestRate(fromAddress("203.0.113.7"), {
    d1: { prepare() { throw new Error("D1_ERROR: overloaded"); } },
    env: {},
    now: START,
    warn: () => {},
  });
  assert.equal(broken?.status, 503);
  assert.doesNotMatch(JSON.stringify(await broken?.json()), /D1_ERROR|overloaded/);
});

// The table comes only from the migrations in drizzle/ (H11).

test("the rate limit uses the migrated table and creates none", async () => {
  const database = createFakeD1();
  assert.equal(await attempt(database, "203.0.113.7", START), null);
  assert.deepEqual(database.statements.filter((sql) => /CREATE\s+TABLE/i.test(sql)), []);
});

test("a database without the migrations refuses the request and logs how to apply them", async () => {
  const warnings: string[] = [];
  const refusal = await limitAiRequestRate(fromAddress("203.0.113.7"), {
    d1: createFakeD1({ migrated: false }),
    env: {},
    now: START,
    warn: (message: string) => {
      warnings.push(message);
    },
  });
  assert.equal(refusal?.status, 503);
  assert.equal((await refusal?.json() as Record<string, unknown>).code, "ai_limit_unavailable");
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /^AI rate limit check failed: the database has no ai_rate table\. Apply the migrations in drizzle\//);
});
