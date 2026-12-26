import assert from "node:assert/strict";
import test from "node:test";
import { REQUEST_BODY_LIMITS } from "../lib/server/request-guards.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";

// These tests call the planner-state route of the built worker, so run
// `pnpm build` first. The D1 binding is an in-memory SQLite database.

const OWNER_COOKIE = /^loadlens_owner=([a-zA-Z0-9-]{16,64}); Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax$/;

async function call(
  database: { prepare(sql: string): unknown },
  method: "GET" | "PUT" | "DELETE",
  options: { cookie?: string; body?: unknown; origin?: string } = {},
) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  const { default: worker } = await import(workerUrl.href);
  const headers = new Headers({ "content-type": "application/json" });
  if (options.cookie) headers.set("cookie", options.cookie);
  const response: Response = await worker.fetch(
    new Request(`${options.origin ?? "http://localhost"}/api/planner-state?scope=weekly`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    }),
    {
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
      DB: database,
    },
    { waitUntil() {}, passThroughOnException() {} },
  );
  return {
    status: response.status,
    setCookie: response.headers.get("set-cookie"),
    body: response.status === 204 ? null : (await response.json()) as Record<string, unknown>,
  };
}

function ownerIn(setCookie: string | null) {
  const match = OWNER_COOKIE.exec(setCookie ?? "");
  assert.ok(match, `unexpected Set-Cookie: ${setCookie}`);
  return match[1];
}

const saved = { schemaVersion: 1, state: { note: "saved week" } };

/** Collects console.warn lines, as the server log would show them. */
function captureWarnings() {
  const original = console.warn;
  const lines: string[] = [];
  console.warn = (...parts: unknown[]) => {
    lines.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "));
  };
  return { lines, restore: () => { console.warn = original; } };
}

test("owner cookie: a first visit with no cookie is given one", async () => {
  const database = createFakeD1();
  const result = await call(database, "GET");
  assert.equal(result.status, 200);
  assert.equal(result.body?.state, null);
  ownerIn(result.setCookie);
});

test("owner cookie: a valid cookie is kept, renewed for another year, and finds its own data", async () => {
  const database = createFakeD1();
  const cookie = "theme=dark; loadlens_owner=0123456789abcdef-valid; other=1";

  // Each visit sends the same id back with a fresh Max-Age, so the cookie
  // runs a year from the last visit, not the first.
  const write = await call(database, "PUT", { cookie, body: saved });
  assert.equal(write.status, 200);
  assert.equal(ownerIn(write.setCookie), "0123456789abcdef-valid");

  const read = await call(database, "GET", { cookie });
  assert.equal(ownerIn(read.setCookie), "0123456789abcdef-valid");
  assert.deepEqual(read.body?.state, saved.state);

  const stranger = await call(database, "GET", { cookie: "loadlens_owner=fedcba9876543210-other" });
  assert.equal(stranger.body?.state, null);
});

test("owner cookie: a malformed cookie is replaced, and the data saved with it can be read again", async () => {
  const malformed = [
    "loadlens_owner=short",
    "loadlens_owner=has spaces and !! marks",
    "loadlens_owner=",
    `loadlens_owner=${"a".repeat(65)}`,
    "loadlens_owner=abc=def=0123456789abcdef",
  ];
  for (const cookie of malformed) {
    const database = createFakeD1();
    const write = await call(database, "PUT", { cookie, body: saved });
    assert.equal(write.status, 200, cookie);
    const ownerId = ownerIn(write.setCookie);

    // The browser now holds the new cookie, so the next visit finds the data.
    const read = await call(database, "GET", { cookie: `loadlens_owner=${ownerId}` });
    assert.equal(ownerIn(read.setCookie), ownerId, cookie);
    assert.deepEqual(read.body?.state, saved.state, cookie);
  }
});

test("owner cookie: every method replaces a malformed cookie, and https adds Secure", async () => {
  const database = createFakeD1();
  for (const method of ["GET", "PUT", "DELETE"] as const) {
    const result = await call(database, method, {
      cookie: "loadlens_owner=bad",
      body: method === "PUT" ? saved : undefined,
    });
    ownerIn(result.setCookie);
  }
  const secure = await call(database, "GET", { origin: "https://loadlens.example" });
  assert.match(secure.setCookie ?? "", /; SameSite=Lax; Secure$/);
});

test("owner cookie: on https it is a __Host- cookie, and a plain one another site could set is ignored", async () => {
  const database = createFakeD1();
  const origin = "https://loadlens.example";
  const write = await call(database, "PUT", { origin, body: saved });
  assert.equal(write.status, 200);
  const ownerId =
    /^__Host-loadlens_owner=([a-zA-Z0-9-]{16,64}); Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure$/
      .exec(write.setCookie ?? "")?.[1];
  assert.ok(ownerId, `unexpected Set-Cookie: ${write.setCookie}`);

  const own = await call(database, "GET", { origin, cookie: `__Host-loadlens_owner=${ownerId}` });
  assert.ok(own.setCookie?.startsWith(`__Host-loadlens_owner=${ownerId}; `), "renewed under the same name and id");
  assert.deepEqual(own.body?.state, saved.state);

  // The same id in a plain cookie, as another site under the same parent
  // domain could plant it, opens nothing.
  const planted = await call(database, "GET", { origin, cookie: `loadlens_owner=${ownerId}` });
  assert.equal(planted.body?.state, null);
  assert.match(planted.setCookie ?? "", /^__Host-loadlens_owner=/);
});

test("planner state: a save over the size limit is refused with 413, and a large one within it is kept", async () => {
  const database = createFakeD1();
  const cookie = "loadlens_owner=0123456789abcdef-valid";
  const limit = REQUEST_BODY_LIMITS.plannerState;

  const oversized = await call(database, "PUT", { cookie, body: { schemaVersion: 1, state: { note: "x".repeat(limit) } } });
  assert.equal(oversized.status, 413);

  const large = { schemaVersion: 1, state: { note: "x".repeat(limit - 1_000) } };
  assert.equal((await call(database, "PUT", { cookie, body: large })).status, 200);
  assert.deepEqual((await call(database, "GET", { cookie })).body?.state, large.state);
});

test("planner state: a storage failure answers a plain message and logs the detail on the server", async () => {
  const broken = {
    prepare() {
      throw new Error("D1_ERROR: database is locked: SQLITE_BUSY");
    },
  };
  const warnings = captureWarnings();
  try {
    for (const method of ["GET", "PUT", "DELETE"] as const) {
      const result = await call(broken, method, {
        cookie: "loadlens_owner=0123456789abcdef-valid",
        body: method === "PUT" ? saved : undefined,
      });
      assert.equal(result.status, 500, method);
      assert.equal(result.body?.message, "LoadLens could not access saved planner data.", method);
      assert.doesNotMatch(JSON.stringify(result.body), /D1_ERROR|SQLITE|locked/, method);
    }
  } finally {
    warnings.restore();
  }
  assert.equal(warnings.lines.filter((line) => /^Planner state storage failed \{.*D1_ERROR: database is locked/.test(line)).length, 3);
});

// The table comes only from the migrations in drizzle/ (H11).

test("planner state: requests use the migrated table and create none", async () => {
  const database = createFakeD1();
  const cookie = "loadlens_owner=0123456789abcdef-valid";
  assert.equal((await call(database, "PUT", { cookie, body: saved })).status, 200);
  assert.deepEqual((await call(database, "GET", { cookie })).body?.state, saved.state);
  assert.equal((await call(database, "DELETE", { cookie })).status, 204);
  assert.deepEqual(database.statements.filter((sql) => /CREATE\s+TABLE/i.test(sql)), []);
});

test("planner state: a database without the migrations answers a plain 500 and logs how to apply them", async () => {
  const database = createFakeD1({ migrated: false });
  const warnings = captureWarnings();
  let result;
  try {
    result = await call(database, "GET", { cookie: "loadlens_owner=0123456789abcdef-valid" });
  } finally {
    warnings.restore();
  }
  assert.equal(result.status, 500);
  assert.equal(result.body?.message, "LoadLens could not access saved planner data.");
  const hints = warnings.lines.filter((line) =>
    /^Planner state storage failed: the database has no planner_states table\. Apply the migrations in drizzle\//.test(line));
  assert.equal(hints.length, 1);
});

test("planner state: a save whose body is null is refused as invalid, not logged as a storage failure", async () => {
  const warnings = captureWarnings();
  let result;
  try {
    result = await call(createFakeD1(), "PUT", { cookie: "loadlens_owner=0123456789abcdef-valid", body: null });
  } finally {
    warnings.restore();
  }
  assert.equal(result.status, 400);
  assert.equal(result.body?.message, "Planner state is invalid.");
  assert.deepEqual(warnings.lines.filter((line) => /storage failed/.test(line)), []);
});

test("planner state: an upload that breaks off is refused, not logged as a storage failure", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  const { default: worker } = await import(workerUrl.href);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"schemaVersion":1,'));
      controller.error(new Error("connection reset"));
    },
  });
  const warnings = captureWarnings();
  let response: Response;
  try {
    response = await worker.fetch(
      new Request("http://localhost/api/planner-state?scope=weekly", {
        method: "PUT",
        headers: { "content-type": "application/json", cookie: "loadlens_owner=0123456789abcdef-valid" },
        body,
        duplex: "half",
      } as RequestInit),
      {
        ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
        DB: createFakeD1(),
      },
      { waitUntil() {}, passThroughOnException() {} },
    );
  } finally {
    warnings.restore();
  }
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as Record<string, unknown>).message, "Planner state did not arrive in full.");
  assert.deepEqual(warnings.lines.filter((line) => /storage failed/.test(line)), []);
});
