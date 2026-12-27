import assert from "node:assert/strict";
import test from "node:test";
import { CLEANUP_BATCH_SIZE, UNUSED_RETENTION_DAYS } from "../db/unused-rows.ts";
import { ownerMark } from "../lib/server/owner.ts";
import { REQUEST_BODY_LIMITS } from "../lib/server/request-guards.ts";
import { brokenUpload } from "./helpers/broken-upload.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";

// These tests call the planner-state route of the built worker, so run
// `pnpm build` first. The D1 binding is an in-memory SQLite database.

const OWNER_COOKIE = /^loadlens_owner=([a-zA-Z0-9-]{16,64}); Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax$/;

/**
 * Calls the route. A save or a reset says whose planner its page has loaded, by
 * the mark that the load gave: the browser's of the cookie, unless `body` says another.
 */
async function call(
  database: { prepare(sql: string): unknown },
  method: "GET" | "PUT" | "DELETE",
  options: { cookie?: string; body?: object | null; origin?: string } = {},
) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  const { default: worker } = await import(workerUrl.href);
  const headers = new Headers({ "content-type": "application/json" });
  if (options.cookie) headers.set("cookie", options.cookie);
  const [, ownerId = ""] = /loadlens_owner=([^;]*)/.exec(options.cookie ?? "") ?? [];
  const body = options.body && { owner: await ownerMark({ ownerId, cookies: [] }), ...options.body };
  const response: Response = await worker.fetch(
    new Request(`${options.origin ?? "http://localhost"}/api/planner-state?scope=weekly`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { DB: database },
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

type Revision = { page: string; save: number };

const PAGE = "page-a-0123456789";

/** A save as a page of the app sends it, by default the first one of a page that found nothing stored. */
function saveOf(state: unknown, revision: Revision = { page: PAGE, save: 1 }, replaces: Revision | null = null) {
  return { schemaVersion: 1, state, revision, replaces };
}

const saved = saveOf({ note: "saved week" });

/** Collects console lines of one kind, as the server log would show them. */
function captureConsole(method: "warn" | "log") {
  const original = console[method];
  const lines: string[] = [];
  console[method] = (...parts: unknown[]) => {
    lines.push(parts.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" "));
  };
  return { lines, restore: () => { console[method] = original; } };
}

function captureWarnings() {
  return captureConsole("warn");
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
    const ownerId = ownerIn((await call(database, "GET", { cookie })).setCookie);

    // The browser now holds the new cookie, and saves and reads with it.
    const renewed = `loadlens_owner=${ownerId}`;
    assert.equal((await call(database, "PUT", { cookie: renewed, body: saved })).status, 200, cookie);
    const read = await call(database, "GET", { cookie: renewed });
    assert.equal(ownerIn(read.setCookie), ownerId, cookie);
    assert.deepEqual(read.body?.state, saved.state, cookie);
  }
});

test("owner cookie: a load and a reset replace a malformed cookie, and https adds Secure", async () => {
  const database = createFakeD1();
  for (const method of ["GET", "DELETE"] as const) {
    ownerIn((await call(database, method, { cookie: "loadlens_owner=bad" })).setCookie);
  }
  const secure = await call(database, "GET", { origin: "https://loadlens.example" });
  assert.match(secure.setCookie ?? "", /; SameSite=Lax; Secure$/);
});

test("owner cookie: on https it is a __Host- cookie, and a plain one another site could set is ignored", async () => {
  const database = createFakeD1();
  const origin = "https://loadlens.example";
  const first = await call(database, "GET", { origin });
  const ownerId =
    /^__Host-loadlens_owner=([a-zA-Z0-9-]{16,64}); Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure$/
      .exec(first.setCookie ?? "")?.[1];
  assert.ok(ownerId, `unexpected Set-Cookie: ${first.setCookie}`);

  const cookie = `__Host-loadlens_owner=${ownerId}`;
  assert.equal((await call(database, "PUT", { origin, cookie, body: saved })).status, 200);
  const own = await call(database, "GET", { origin, cookie });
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

  const oversized = await call(database, "PUT", { cookie, body: saveOf({ note: "x".repeat(limit) }) });
  assert.equal(oversized.status, 413);

  const large = saveOf({ note: "x".repeat(limit - 1_000) });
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

test("planner state: an upload that breaks off changes nothing, and is not logged as a storage failure", async () => {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  const { default: worker } = await import(workerUrl.href);
  const database = createFakeD1();
  const cookie = "loadlens_owner=0123456789abcdef-valid";
  assert.equal((await call(database, "PUT", { cookie, body: saved })).status, 200);
  const warnings = captureWarnings();
  try {
    // A reset without a body deletes what is there, so one that broke off must not pass for it.
    for (const [method, start] of [["PUT", '{"schemaVersion":1,'], ["DELETE", ""]]) {
      const response: Response = await worker.fetch(
        new Request("http://localhost/api/planner-state?scope=weekly", {
          method,
          headers: { "content-type": "application/json", cookie },
          ...brokenUpload(start),
        }),
        { DB: database },
        { waitUntil() {}, passThroughOnException() {} },
      );
      assert.equal(response.status, 400, method);
      assert.equal(((await response.json()) as Record<string, unknown>).code, "request_incomplete", method);
    }
  } finally {
    warnings.restore();
  }
  assert.deepEqual(warnings.lines, []);
  assert.deepEqual((await call(database, "GET", { cookie })).body?.state, saved.state);
});

// Every save says which page sent it, how many saves that page has sent, and
// which stored save it replaces, so that a page left open cannot put its old
// plan over newer work (P16).

const OTHER_PAGE = "page-b-0123456789";
const BROWSER = "loadlens_owner=0123456789abcdef-valid";

/** Saves a note as `[page, count]`, replacing the stored `[page, count]` that the page knows of. */
async function saveNote(
  database: { prepare(sql: string): unknown },
  note: string,
  [page, save]: [string, number],
  replaces: [string, number] | null,
) {
  const basis = replaces && { page: replaces[0], save: replaces[1] };
  return (await call(database, "PUT", { cookie: BROWSER, body: saveOf({ note }, { page, save }, basis) })).status;
}

async function storedNote(database: { prepare(sql: string): unknown }) {
  const { body } = await call(database, "GET", { cookie: BROWSER });
  return [(body?.state as { note: string } | null)?.note ?? null, body?.revision];
}

test("revisions: a page left open cannot save over what another page has saved since", async () => {
  const database = createFakeD1();
  assert.deepEqual(await storedNote(database), [null, null]);
  assert.equal(await saveNote(database, "first", [PAGE, 1], null), 200);
  assert.deepEqual(await storedNote(database), ["first", { page: PAGE, save: 1 }]);

  // Another page loads that and saves a change of its own.
  assert.equal(await saveNote(database, "newer", [OTHER_PAGE, 1], [PAGE, 1]), 200);
  assert.equal(await saveNote(database, "old", [PAGE, 2], [PAGE, 1]), 409);
  assert.deepEqual(await storedNote(database), ["newer", { page: OTHER_PAGE, save: 1 }]);

  // Once the first page has loaded the newer plan, it can save again.
  assert.equal(await saveNote(database, "newest", [PAGE, 3], [OTHER_PAGE, 1]), 200);
  assert.deepEqual(await storedNote(database), ["newest", { page: PAGE, save: 3 }]);
});

test("revisions: a page is never refused for its own earlier save, also when the answer to it was lost", async () => {
  const database = createFakeD1();
  // The page hears nothing about its first two saves, so it still takes the
  // database for empty when it sends the third.
  assert.equal(await saveNote(database, "one", [PAGE, 1], null), 200);
  assert.equal(await saveNote(database, "two", [PAGE, 2], null), 200);
  assert.equal(await saveNote(database, "three", [PAGE, 3], null), 200);
  // A browser may send a request again when its connection drops.
  assert.equal(await saveNote(database, "three", [PAGE, 3], null), 200);
  assert.deepEqual(await storedNote(database), ["three", { page: PAGE, save: 3 }]);
});

test("revisions: a save that arrives after a later one of the same page does not replace it", async () => {
  const database = createFakeD1();
  await saveNote(database, "first", [PAGE, 1], null);
  assert.equal(await saveNote(database, "later", [PAGE, 3], [PAGE, 1]), 200);
  assert.equal(await saveNote(database, "earlier", [PAGE, 2], [PAGE, 1]), 409);
  assert.deepEqual(await storedNote(database), ["later", { page: PAGE, save: 3 }]);
});

test("revisions: with nothing stored, only a page that found nothing may save, and only the first of them", async () => {
  const database = createFakeD1();
  // The plan this page loaded has been deleted since, by a reset elsewhere.
  assert.equal(await saveNote(database, "deleted", [PAGE, 2], [PAGE, 1]), 409);
  assert.deepEqual(await storedNote(database), [null, null]);

  assert.equal(await saveNote(database, "first", [PAGE, 1], null), 200);
  assert.equal(await saveNote(database, "second", [OTHER_PAGE, 1], null), 409);
  assert.deepEqual(await storedNote(database), ["first", { page: PAGE, save: 1 }]);
});

test("revisions: a reset deletes only a plan that its page knows of", async () => {
  const database = createFakeD1();
  const reset = async (revision?: Revision, replaces: Revision | null = null) =>
    (await call(database, "DELETE", { cookie: BROWSER, body: revision && { revision, replaces } })).status;

  await saveNote(database, "first", [PAGE, 1], null);
  await saveNote(database, "newer", [OTHER_PAGE, 1], [PAGE, 1]);
  assert.equal(await reset({ page: PAGE, save: 1 }, { page: PAGE, save: 1 }), 409);
  assert.equal(await reset({ page: PAGE, save: 1 }), 409);
  assert.deepEqual(await storedNote(database), ["newer", { page: OTHER_PAGE, save: 1 }]);

  // The page that saved it, and one that has loaded it, can delete it.
  assert.equal(await reset({ page: OTHER_PAGE, save: 1 }), 204);
  assert.deepEqual(await storedNote(database), [null, null]);
  await saveNote(database, "again", [OTHER_PAGE, 2], null);
  assert.equal(await reset({ page: PAGE, save: 1 }, { page: OTHER_PAGE, save: 2 }), 204);
  assert.deepEqual(await storedNote(database), [null, null]);
  assert.equal(await reset({ page: PAGE, save: 1 }, { page: OTHER_PAGE, save: 2 }), 204, "nothing is left to delete");

  // A page whose plan did not load knows nothing of it, and may still start over.
  await saveNote(database, "does not load", [PAGE, 1], null);
  assert.equal(await reset(), 204);
  assert.deepEqual(await storedNote(database), [null, null]);
});

test("revisions: a save or a reset that does not say clearly what it replaces is refused as invalid", async () => {
  const database = createFakeD1();
  await saveNote(database, "first", [PAGE, 1], null);
  const revision = { page: PAGE, save: 2 };
  const replaces = { page: PAGE, save: 1 };
  const unclear: Array<[string, object]> = [
    ["no word on whose planner it has", { owner: undefined, revision, replaces }],
    ["an owner that is no text", { owner: 7, revision, replaces }],
    ["no revision", { replaces }],
    ["no word on what it replaces", { revision }],
    ["a nameless page", { revision: { page: "", save: 2 }, replaces }],
    ["a page name that is no text", { revision: { page: 7, save: 2 }, replaces }],
    ["an endless page name", { revision: { page: "x".repeat(65), save: 2 }, replaces }],
    ["a save that is no whole number", { revision: { page: PAGE, save: 1.5 }, replaces }],
    ["a save counted in text", { revision: { page: PAGE, save: "2" }, replaces }],
    ["replacing something unnamed", { revision, replaces: { save: 1 } }],
    ["replacing a list", { revision, replaces: [replaces] }],
  ];
  for (const [what, basis] of unclear) {
    const save = await call(database, "PUT", {
      cookie: BROWSER,
      body: { schemaVersion: 1, state: { note: "unclear" }, ...basis },
    });
    assert.equal(save.status, 400, `a save with ${what}`);
    assert.equal((await call(database, "DELETE", { cookie: BROWSER, body: basis })).status, 400, `a reset with ${what}`);
  }
  assert.deepEqual(await storedNote(database), ["first", { page: PAGE, save: 1 }]);
});

test("revisions: a page that was opened for someone else neither saves nor resets, also with nothing stored", async () => {
  const database = createFakeD1();
  const first = await call(database, "GET", { cookie: BROWSER });
  const other = await call(database, "GET", { cookie: "loadlens_owner=fedcba9876543210-other" });
  const [mark, otherMark] = [first.body?.owner, other.body?.owner];
  assert.equal((await call(database, "GET", { cookie: BROWSER })).body?.owner, mark, "an owner keeps their mark");
  assert.notEqual(mark, otherMark);
  // Whoever knows the id in the cookie can open the plans, and a script of the page must not.
  assert.doesNotMatch(JSON.stringify(first.body), /0123456789abcdef/);

  // The page found nothing stored for the browser that it was opened in, and neither has this one.
  const elsewhere = { ...saved, owner: otherMark };
  assert.equal((await call(database, "PUT", { cookie: BROWSER, body: elsewhere })).status, 409);
  assert.deepEqual(await storedNote(database), [null, null]);

  await saveNote(database, "own", [PAGE, 1], null);
  assert.equal((await call(database, "DELETE", { cookie: BROWSER, body: elsewhere })).status, 409);
  assert.deepEqual(await storedNote(database), ["own", { page: PAGE, save: 1 }]);
});

test("owner cookie: a browser that keeps no cookies hears that it cannot save, not that something newer is saved", async () => {
  const database = createFakeD1();
  const { body: loaded } = await call(database, "GET");
  for (const cookie of [undefined, "theme=dark", "loadlens_owner=bad"]) {
    for (const method of ["PUT", "DELETE"] as const) {
      const refused = await call(database, method, { cookie, body: { ...saved, owner: loaded?.owner } });
      assert.equal(refused.status, 400, `${method} with ${cookie}`);
      assert.match(String(refused.body?.message), /keeps no cookies/);
      // With a new one, the page's next save would come from someone else.
      assert.equal(refused.setCookie, null);
    }
  }
  assert.equal(database.sqlite.prepare("SELECT count(*) AS n FROM planner_states").get()?.n, 0);
  // A browser whose sign-in has ended has said who it is. For that student something else is stored now.
  const signedOut = await call(database, "PUT", {
    cookie: `loadlens_sign_in=${"0123456789abcdef".repeat(4)}.zoe%40school.example`,
    body: { ...saved, owner: loaded?.owner },
  });
  assert.equal(signedOut.status, 409);
});

test("revisions: a plan stored before they existed opens, and a page that loaded it can save over it", async () => {
  const database = createFakeD1({ migratedBefore: "0007" });
  database.sqlite
    .prepare("INSERT INTO planner_states (owner_id, scope, schema_version, payload) VALUES (?, 'weekly', 1, ?)")
    .run("0123456789abcdef-valid", JSON.stringify({ note: "old" }));
  database.migrateFrom("0007");

  const [note, revision] = await storedNote(database) as [string, Revision];
  assert.equal(note, "old");
  assert.equal(await saveNote(database, "blind", [PAGE, 1], null), 409);
  assert.equal(await saveNote(database, "new", [PAGE, 1], [revision.page, revision.save]), 200);
  assert.deepEqual(await storedNote(database), ["new", { page: PAGE, save: 1 }]);
});

// Saved plans are stored per browser (owner) and planner (scope), and a daily
// job deletes the ones nobody opens for a year (T10).

const OWNER = "0123456789abcdef-valid";
const DAY = 24 * 60 * 60 * 1000;

type FakeD1 = ReturnType<typeof createFakeD1>;

/** Runs the daily job of the built worker, as its Cron Trigger would. */
async function runCleanup(database: { prepare(sql: string): unknown }, scheduledTime: number) {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  const { default: worker } = await import(workerUrl.href);
  await worker.scheduled(
    { scheduledTime, cron: "30 9 * * *", noRetry() {} },
    { DB: database },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

/** A time in the format SQLite's CURRENT_TIMESTAMP writes. */
function sqliteTime(time: number) {
  return new Date(time).toISOString().replace("T", " ").slice(0, 19);
}

/** SQLite's own clock, moved by a modifier such as "-1 minute". */
function sqliteNow(database: FakeD1, modifier: string) {
  return String(database.sqlite.prepare("SELECT datetime('now', ?) AS time").get(modifier)?.time);
}

function openedAt(database: FakeD1) {
  return String(database.sqlite.prepare("SELECT opened_at FROM planner_states").get()?.opened_at);
}

/** What a run of the daily job logs, in this order. */
const NOTHING_DELETED = {
  plans: "Planner cleanup deleted 0 saved plans that nobody had opened for a year.",
  links: "Canvas cleanup deleted 0 Canvas links that nobody had used for a year.",
  accounts: "Account cleanup deleted 0 accounts that nobody had used for a year.",
  signIns: "Sign-in cleanup deleted 0 sign-ins that nobody had used for a year.",
  browsers: "Allowance cleanup deleted 0 browser counts of earlier days.",
  addresses: "Address cleanup deleted 0 address counts of earlier days.",
  minutes: "Rate cleanup deleted 0 minute counts of earlier days.",
  days: "Budget cleanup deleted 0 day counts of earlier days.",
};

const logOfRun = (deleted: Partial<typeof NOTHING_DELETED>) => Object.values({ ...NOTHING_DELETED, ...deleted });

function linkOwners(database: FakeD1) {
  return database.sqlite.prepare("SELECT owner_id FROM canvas_links ORDER BY owner_id").all()
    .map((row) => String(row.owner_id));
}

function ownersLeft(database: FakeD1) {
  return database.sqlite
    .prepare("SELECT owner_id FROM planner_states ORDER BY owner_id")
    .all()
    .map((row) => String(row.owner_id));
}

test("planner state: a save is stored under its browser's owner id and its planner, each in its own column", async () => {
  const database = createFakeD1();
  assert.equal((await call(database, "PUT", { cookie: `loadlens_owner=${OWNER}`, body: saved })).status, 200);
  const stored = database.sqlite
    .prepare("SELECT owner_id, scope FROM planner_states")
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(stored, [{ owner_id: OWNER, scope: "weekly" }]);
});

test("planner state: a week saved before the storage change still opens for its browser, and for no other", async () => {
  const database = createFakeD1({ migratedBefore: "0005" });
  database.sqlite
    .prepare("INSERT INTO planner_states (scope, schema_version, payload) VALUES (?, 1, ?)")
    .run(`${OWNER}:weekly`, JSON.stringify(saved.state));
  database.migrateFrom("0005");

  const read = await call(database, "GET", { cookie: `loadlens_owner=${OWNER}` });
  assert.deepEqual(read.body?.state, saved.state);
  const stranger = await call(database, "GET", { cookie: "loadlens_owner=fedcba9876543210-other" });
  assert.equal(stranger.body?.state, null);
});

test("planner state: opening a saved plan marks it opened, writing at most once a day", async () => {
  const database = createFakeD1();
  const cookie = `loadlens_owner=${OWNER}`;
  await call(database, "PUT", { cookie, body: saved });

  database.sqlite.exec("UPDATE planner_states SET opened_at = '2026-01-01 00:00:00'");
  await call(database, "GET", { cookie });
  assert.ok(openedAt(database) >= sqliteNow(database, "-1 minute"), "a plan opened after a long time away is marked opened now");

  const recent = sqliteNow(database, "-2 hours");
  database.sqlite.prepare("UPDATE planner_states SET opened_at = ?").run(recent);
  await call(database, "GET", { cookie });
  assert.equal(openedAt(database), recent, "a plan opened again within a day is not written again");
});

test("planner state: a plan still opens when marking it opened fails, and the failure is logged", async () => {
  const database = createFakeD1();
  const cookie = `loadlens_owner=${OWNER}`;
  await call(database, "PUT", { cookie, body: saved });
  database.sqlite.exec("UPDATE planner_states SET opened_at = '2026-01-01 00:00:00'");
  const marksFail = {
    prepare(sql: string) {
      if (/^UPDATE planner_states SET opened_at/.test(sql.trim())) {
        throw new Error("D1_ERROR: too many writes");
      }
      return database.prepare(sql);
    },
  };

  const warnings = captureWarnings();
  let read;
  try {
    read = await call(marksFail, "GET", { cookie });
  } finally {
    warnings.restore();
  }
  assert.equal(read.status, 200);
  assert.deepEqual(read.body?.state, saved.state);
  assert.equal(warnings.lines.filter((line) => /^Marking a saved plan opened failed \{.*too many writes/.test(line)).length, 1);
});

test("planner state: a reset deletes only its own browser's plan for that planner", async () => {
  const database = createFakeD1();
  const insert = database.sqlite.prepare(
    "INSERT INTO planner_states (owner_id, scope, schema_version, payload) VALUES (?, ?, 1, '{}')",
  );
  insert.run(OWNER, "weekly");
  insert.run(OWNER, "courses");
  insert.run("fedcba9876543210-other", "weekly");

  assert.equal((await call(database, "DELETE", { cookie: `loadlens_owner=${OWNER}` })).status, 204);
  const left = database.sqlite
    .prepare("SELECT owner_id, scope FROM planner_states ORDER BY owner_id, scope")
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(left, [
    { owner_id: OWNER, scope: "courses" },
    { owner_id: "fedcba9876543210-other", scope: "weekly" },
  ]);
});

test("planner state: saving a plan also marks it opened", async () => {
  const database = createFakeD1();
  const cookie = `loadlens_owner=${OWNER}`;
  await call(database, "PUT", { cookie, body: saved });
  database.sqlite.exec("UPDATE planner_states SET opened_at = '2026-01-01 00:00:00'");
  await call(database, "PUT", { cookie, body: saved });
  assert.ok(openedAt(database) >= sqliteNow(database, "-1 minute"));
});

test("cleanup: the daily job deletes plans nobody opened for over a year, keeps the rest, and logs only the count", async () => {
  const database = createFakeD1();
  const now = Date.parse("2027-06-01T09:30:00Z");
  const insert = database.sqlite.prepare(
    "INSERT INTO planner_states (owner_id, scope, schema_version, payload, opened_at) VALUES (?, ?, 1, '{}', ?)",
  );
  // The job waits one day past the year, because opening a plan marks it at
  // most once a day: it never deletes a plan opened within the last year.
  insert.run("owner-a-unopened-a-year-and-a-day", "weekly", sqliteTime(now - (UNUSED_RETENTION_DAYS + 1) * DAY - 60_000));
  insert.run("owner-b-unopened-a-year-and-hours", "weekly", sqliteTime(now - UNUSED_RETENTION_DAYS * DAY - 12 * 60 * 60 * 1000));
  insert.run("owner-c-opened-last-month", "courses", sqliteTime(now - 30 * DAY));

  const logs = captureConsole("log");
  try {
    await runCleanup(database, now);
  } finally {
    logs.restore();
  }
  assert.deepEqual(ownersLeft(database), ["owner-b-unopened-a-year-and-hours", "owner-c-opened-last-month"]);
  assert.deepEqual(logs.lines, logOfRun({
    plans: "Planner cleanup deleted 1 saved plan that nobody had opened for a year.",
  }));
});

test("cleanup: the daily job deletes the Canvas links, accounts and sign-ins that nobody used for over a year", async () => {
  const database = createFakeD1();
  const now = Date.parse("2027-06-01T09:30:00Z");
  const tables = [["canvas_links", "owner_id", "link"], ["accounts", "google_id", "owner_id"], ["sign_ins", "token_hash", "google_id"]];
  for (const [table, id, other] of tables) {
    const insert = database.sqlite.prepare(`INSERT INTO ${table} (${id}, ${other}, used_at) VALUES (?, 'x', ?)`);
    insert.run("a-unused-a-year-and-a-day", sqliteTime(now - (UNUSED_RETENTION_DAYS + 1) * DAY - 60_000));
    insert.run("b-unused-a-year-and-hours", sqliteTime(now - UNUSED_RETENTION_DAYS * DAY - 12 * 60 * 60 * 1000));
    insert.run("c-used-last-month", sqliteTime(now - 30 * DAY));
  }

  const logs = captureConsole("log");
  try {
    await runCleanup(database, now);
  } finally {
    logs.restore();
  }
  for (const [table, id] of tables) {
    const left = database.sqlite.prepare(`SELECT ${id} AS id FROM ${table} ORDER BY ${id}`).all();
    assert.deepEqual(left.map((row) => row.id), ["b-unused-a-year-and-hours", "c-used-last-month"], table);
  }
  assert.deepEqual(logs.lines, logOfRun({
    links: "Canvas cleanup deleted 1 Canvas link that nobody had used for a year.",
    accounts: "Account cleanup deleted 1 account that nobody had used for a year.",
    signIns: "Sign-in cleanup deleted 1 sign-in that nobody had used for a year.",
  }));
});

test("cleanup: the daily job deletes the counts of AI requests of earlier days, with their network addresses, and keeps today's", async () => {
  const database = createFakeD1();
  database.sqlite.exec(`
    INSERT INTO ai_usage (owner_id, day, requests) VALUES ('a', '2027-05-30', 3), ('a', '2027-05-31', 30), ('a', '2027-06-01', 2), ('b', '2027-05-31', 1);
    INSERT INTO ai_address_day (address, day, requests) VALUES ('192.0.2.1', '2027-05-31', 20), ('192.0.2.2', '2027-06-01', 5);
    INSERT INTO ai_rate (address, window_start, requests) VALUES ('192.0.2.1', '2027-05-31T23:59', 10), ('calendar 192.0.2.1', '2026-12-31T08:00', 1), ('192.0.2.2', '2027-06-01T00:00', 1);
    INSERT INTO ai_budget (day, requests) VALUES ('2027-05-31', 50), ('2027-06-01', 7);
  `);

  const logs = captureConsole("log");
  try {
    await runCleanup(database, Date.parse("2027-06-01T09:30:00Z"));
  } finally {
    logs.restore();
  }
  const rowsOf = (table: string) => database.sqlite.prepare(`SELECT * FROM ${table}`).all().map((row) => Object.values(row));
  assert.deepEqual(rowsOf("ai_usage"), [["a", "2027-06-01", 2]]);
  assert.deepEqual(rowsOf("ai_address_day"), [["192.0.2.2", "2027-06-01", 5]]);
  assert.deepEqual(rowsOf("ai_rate"), [["192.0.2.2", "2027-06-01T00:00", 1]]);
  assert.deepEqual(rowsOf("ai_budget"), [["2027-06-01", 7]]);
  assert.deepEqual(logs.lines, logOfRun({
    browsers: "Allowance cleanup deleted 3 browser counts of earlier days.",
    addresses: "Address cleanup deleted 1 address count of earlier days.",
    minutes: "Rate cleanup deleted 2 minute counts of earlier days.",
    days: "Budget cleanup deleted 1 day count of earlier days.",
  }));
});

test("cleanup: one run deletes a bounded number of plans, and the next run deletes the rest", async () => {
  const database = createFakeD1();
  const now = Date.parse("2027-06-01T09:30:00Z");
  const insert = database.sqlite.prepare(
    "INSERT INTO planner_states (owner_id, scope, schema_version, payload, opened_at) VALUES (?, 'weekly', 1, '{}', ?)",
  );
  for (let index = 0; index <= CLEANUP_BATCH_SIZE; index += 1) {
    insert.run(`owner-${String(index).padStart(16, "0")}`, sqliteTime(now - 400 * DAY));
  }

  const logs = captureConsole("log");
  try {
    await runCleanup(database, now);
    assert.equal(ownersLeft(database).length, 1);
    await runCleanup(database, now + DAY);
    assert.equal(ownersLeft(database).length, 0);
  } finally {
    logs.restore();
  }
  assert.deepEqual(logs.lines, [
    ...logOfRun({
      plans: `Planner cleanup deleted ${CLEANUP_BATCH_SIZE} saved plans that nobody had opened for a year. More remain for the next run.`,
    }),
    ...logOfRun({ plans: "Planner cleanup deleted 1 saved plan that nobody had opened for a year." }),
  ]);
});

test("cleanup: a database without the migrations fails the run and logs how to apply them", async () => {
  const database = createFakeD1({ migrated: false });
  const warnings = captureWarnings();
  try {
    await assert.rejects(runCleanup(database, Date.now()), /no such table: planner_states/);
  } finally {
    warnings.restore();
  }
  const hints = warnings.lines.filter((line) =>
    /^Planner cleanup failed: the database has no planner_states table\. Apply the migrations in drizzle\//.test(line));
  assert.equal(hints.length, 1);
});

test("cleanup: a table that cannot be cleaned fails the run and keeps the job from no other", async () => {
  const database = createFakeD1();
  const now = Date.parse("2027-06-01T09:30:00Z");
  const old = sqliteTime(now - 400 * DAY);
  database.sqlite.exec(`
    INSERT INTO planner_states (owner_id, scope, schema_version, payload, opened_at) VALUES ('a', 'weekly', 1, '{}', '${old}');
    INSERT INTO canvas_links (owner_id, link, used_at) VALUES ('a', 'sealed', '${old}');
    CREATE TRIGGER busy BEFORE DELETE ON planner_states BEGIN SELECT RAISE(ABORT, 'storage is busy'); END;
  `);
  const warnings = captureWarnings();
  const logs = captureConsole("log");
  try {
    await assert.rejects(runCleanup(database, now), /storage is busy/);
  } finally {
    logs.restore();
    warnings.restore();
  }
  assert.deepEqual([ownersLeft(database), linkOwners(database)], [["a"], []]);
  assert.deepEqual(logs.lines, logOfRun({
    links: "Canvas cleanup deleted 1 Canvas link that nobody had used for a year.",
  }).slice(1));
  assert.equal(warnings.lines.length, 1);
  assert.match(warnings.lines[0], /^Planner cleanup failed .*storage is busy/);
});
