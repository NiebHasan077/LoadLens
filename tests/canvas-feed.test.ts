import assert from "node:assert/strict";
import { mock, test } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { setLoadLensRuntimeEnv } from "../db/runtime-env.ts";
import { LARGEST_CALENDAR } from "../lib/loadlens/calendar-file.ts";
import {
  FEED_REQUESTS_PER_MINUTE,
  handleCanvasDisconnect,
  handleCanvasFeedRequest,
  handleCanvasState,
} from "../lib/server/canvas-feed.ts";
import { canvasLinkKey, openLink } from "../lib/server/canvas-link-key.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { setFetchResponder } from "./helpers/network-guard.ts";

// The route that connects a student's Canvas calendar and fetches it for the
// browser. The link is a secret, so nothing may repeat or log it, and the
// database may hold it only encrypted.

const SECRET = "user_Ab3dEf6hIj9kLm2n";
const FEED = `https://school.instructure.com/feeds/calendars/${SECRET}.ics`;
const CALENDAR = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Zoë\r\nEND:VCALENDAR\r\n";
const KEY = { CANVAS_LINK_KEY: Buffer.alloc(32, 7).toString("base64") };
const OWNER = "0123456789abcdef";
/** The request for the calendar that is connected. */
const KEPT = {};

type Database = ReturnType<typeof createFakeD1>;
type Call = { url: string; init: RequestInit };
type Answer = (call: Call, index: number) => Response | Promise<Response>;

const never: Answer = () => assert.fail("nothing may be fetched");

const calendar = (body: BodyInit = CALENDAR) => new Response(body, { headers: { "content-type": "text/plain" } });
const redirect = (location: string | null, status = 302) =>
  new Response("<html>Moved</html>", { status, headers: location === null ? {} : { location } });

/** Sends a request to the route while `answer` stands in for Canvas. It connects FEED unless it says otherwise. */
async function send(answer: Answer, options: {
  address?: string;
  body?: unknown;
  database?: Database | null;
  env?: { CANVAS_LINK_KEY?: string };
  headers?: Record<string, string>;
  method?: "DELETE" | "GET" | "POST";
  owner?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
} = {}) {
  const calls: Call[] = [];
  const logged: string[] = [];
  setFetchResponder(async (input, init = {}) => {
    assert.equal(typeof input, "string");
    calls.push({ url: String(input), init });
    return answer(calls[calls.length - 1], calls.length - 1);
  });
  const log = (...values: unknown[]) => {
    // Node says once that its SQLite, which stands in for D1, is experimental.
    if (!String(values[0]).includes("ExperimentalWarning")) logged.push(JSON.stringify(values));
  };
  const console_ = (["error", "info", "log", "warn"] as const).map((name) => mock.method(console, name, log));
  const { method = "POST", owner = OWNER } = options;
  const body = "body" in options ? options.body : { link: FEED };
  const request = new Request("https://loadlens.example/api/canvas-feed", {
    method,
    headers: {
      "cf-connecting-ip": options.address ?? "192.0.2.10",
      ...(owner && { cookie: `__Host-loadlens_owner=${owner}` }),
      ...options.headers,
    },
    ...(method === "POST" && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    signal: options.signal,
  });
  const database = options.database === null ? undefined : options.database ?? createFakeD1();
  setLoadLensRuntimeEnv({ DB: database as unknown as D1Database | undefined });
  const settings = { env: options.env ?? KEY, timeoutMs: options.timeoutMs };
  const response = await (method === "GET"
    ? handleCanvasState(request, settings)
    : method === "DELETE"
      ? handleCanvasDisconnect(request)
      : handleCanvasFeedRequest(request, settings));
  const text = await response.text().catch((error: unknown) => error as Error);
  for (const spy of console_) spy.mock.restore();
  setFetchResponder(null);
  setLoadLensRuntimeEnv({});
  const said = JSON.stringify([...response.headers, typeof text === "string" ? text : text.message, logged]);
  assert.ok(!said.includes(SECRET), "the link was repeated");
  return { calls, logged, response, text };
}

type SendOptions = NonNullable<Parameters<typeof send>[1]>;

/** What the route says about the connection, on a page load. */
async function state(options: SendOptions) {
  const { response, text } = await send(never, { ...options, method: "GET" });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("set-cookie"), null, "the planner's own request sets the cookie");
  return JSON.parse(String(text)) as unknown;
}

function linksIn(database: Database) {
  return database.sqlite.prepare("SELECT owner_id, link FROM canvas_links ORDER BY owner_id").all()
    .map((row) => ({ owner: String(row.owner_id), link: String(row.link) }));
}

/** A database in which OWNER has connected FEED. */
async function connected() {
  const database = createFakeD1();
  assert.equal((await send(() => calendar(), { database })).response.status, 200);
  assert.equal(linksIn(database).length, 1);
  return database;
}

/** The JSON of a refusal, which says what to do next. */
async function refusal(answer: Answer, options?: SendOptions) {
  const sent = await send(answer, options);
  assert.equal(sent.response.headers.get("cache-control"), "no-store");
  const { code, message } = JSON.parse(String(sent.text)) as { code: string; message: string };
  assert.equal(typeof message, "string");
  return { ...sent, code, message, status: sent.response.status };
}

test("a connected calendar reaches the browser as it is, and only its link is kept, encrypted", async () => {
  const database = createFakeD1();
  assert.deepEqual(await state({ database }), { canConnect: true, school: null });
  const { calls, logged, response, text } = await send(() => calendar(), {
    database,
    headers: { "user-agent": "The student's browser" },
  });
  assert.equal(response.status, 200);
  assert.equal(text, CALENDAR);
  assert.equal(response.headers.get("content-type"), "text/calendar; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("set-cookie"), null);

  assert.equal(calls.length, 1);
  const { init, url } = calls[0];
  assert.equal(url, FEED);
  assert.deepEqual([init.method ?? "GET", init.body, init.cache, init.redirect], ["GET", undefined, "no-store", "manual"]);
  // Canvas learns nothing about the student but the link, and refuses a client without a name.
  assert.deepEqual(Object.fromEntries(new Headers(init.headers)), {
    accept: "text/calendar",
    "user-agent": "calendar-import/1.0",
  });

  assert.deepEqual(logged, []);
  const tables = database.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>;
  const stored = JSON.stringify(tables.map(({ name }) => database.sqlite.prepare(`SELECT * FROM "${name}"`).all()));
  for (const part of ["school", SECRET, "VCALENDAR"]) assert.ok(!stored.includes(part), part);

  // The server alone can open what it has kept, and reads the calendar with it from then on.
  const key = await canvasLinkKey(KEY);
  const [{ link, owner }] = linksIn(database);
  assert.ok(key);
  assert.equal(owner, OWNER);
  assert.equal(await openLink(link, OWNER, key), FEED);
  assert.deepEqual(await state({ database }), { canConnect: true, school: "school.instructure.com" });
  const again = await send(() => calendar(), { body: KEPT, database });
  assert.equal(again.text, CALENDAR);
  assert.deepEqual(again.calls.map((call) => call.url), [FEED]);
  assert.deepEqual(again.logged, []);
});

test("a browser that has no cookie yet gets one with the calendar it connects", async () => {
  const database = createFakeD1();
  assert.deepEqual(await state({ database, owner: null }), { canConnect: true, school: null });
  const { response } = await send(() => calendar(), { database, owner: null });
  const owner = /^__Host-loadlens_owner=([\w-]{36});/.exec(response.headers.get("set-cookie") ?? "")?.[1];
  assert.ok(owner);
  assert.deepEqual(linksIn(database).map((row) => row.owner), [owner]);
  assert.deepEqual(await state({ database, owner }), { canConnect: true, school: "school.instructure.com" });
  // Nobody else is connected by it, and a browser without a cookie is nobody yet.
  assert.deepEqual(await state({ database }), { canConnect: true, school: null });
  const { code, response: refused, status } = await refusal(never, { body: KEPT, database, owner: null });
  assert.deepEqual([status, code, refused.headers.get("set-cookie")], [404, "not_connected", null]);
});

test("a link is kept only once Canvas has answered with a calendar", async () => {
  const page = (status: number) => () => new Response("<!DOCTYPE html><html></html>", { status });
  const answers: Array<[string, Answer]> = [
    ["link_refused", page(400)],
    ["link_refused", () => redirect("https://school.instructure.com/login")],
    ["canvas_unavailable", page(503)],
    ["not_a_calendar", page(200)],
    ["not_a_calendar", () => new Response(null)],
    ["not_a_calendar", () => calendar("")],
    ["not_a_calendar", () => calendar("BEGIN:VCARD\r\nEND:VCARD")],
  ];
  const database = createFakeD1();
  for (const [expected, answer] of answers) {
    const { code } = await refusal(answer, { database });
    assert.equal(code, expected);
    assert.deepEqual(linksIn(database), [], expected);
  }
  const { message, status } = await refusal(page(200), { database });
  assert.equal(status, 502);
  assert.match(message, /not a calendar/);

  // A link that is no good leaves the one in place that is.
  assert.equal((await send(() => calendar(), { database })).response.status, 200);
  const before = linksIn(database);
  await refusal(page(400), { body: { link: FEED.replace(SECRET, "user_wrong") }, database });
  assert.deepEqual(linksIn(database), before);
  const moved = FEED.replace("school.instructure.com", "canvas.school.edu");
  assert.equal((await send(() => calendar(), { body: { link: moved }, database })).response.status, 200);
  assert.deepEqual(await state({ database }), { canConnect: true, school: "canvas.school.edu" });
  assert.equal(linksIn(database).length, 1);
});

test("a calendar may begin with an empty line, and may arrive in the smallest pieces", async () => {
  for (const text of [CALENDAR, `\uFEFF${CALENDAR}`, `\r\n${CALENDAR}`]) {
    const pieces = [...new TextEncoder().encode(text)].map((byte) => Uint8Array.of(byte));
    const { response, text: received } = await send(() => calendar(new ReadableStream({
      start(controller) {
        for (const piece of pieces) controller.enqueue(piece);
        controller.close();
      },
    })));
    assert.equal(response.status, 200);
    // Reading a response as text drops the mark that some calendars begin with.
    assert.equal(received, text.replace("\uFEFF", ""));
  }
});

test("a student whose kept link no longer works learns how to go on, and the link stays until they disconnect", async () => {
  const database = await connected();
  for (const answer of [
    () => new Response("<html>", { status: 400 }),
    () => new Response("<html>", { status: 200 }),
    () => redirect("https://school.instructure.com/login"),
  ]) {
    const { code, message, status } = await refusal(answer, { body: KEPT, database });
    assert.deepEqual([status, code], [502, "kept_link_refused"]);
    assert.match(message, /Disconnect/);
  }
  const { code } = await refusal(() => new Response(null, { status: 503 }), { body: KEPT, database });
  assert.equal(code, "canvas_unavailable");
  assert.deepEqual(await state({ database }), { canConnect: true, school: "school.instructure.com" });
});

test("disconnecting deletes the link of this browser and of no other", async () => {
  const database = await connected();
  const other = "fedcba9876543210";
  await send(() => calendar(), { database, owner: other });
  const { response, text } = await send(never, { database, method: "DELETE" });
  assert.deepEqual([response.status, text, response.headers.get("cache-control")], [204, "", "no-store"]);
  assert.deepEqual(linksIn(database).map(({ owner }) => owner), [other]);
  assert.deepEqual(await state({ database }), { canConnect: true, school: null });
  const { code, message, status } = await refusal(never, { body: KEPT, database });
  assert.deepEqual([status, code], [404, "not_connected"]);
  assert.match(message, /Copy it again/);
  // To disconnect twice, or from a browser without a cookie, changes nothing.
  for (const owner of [OWNER, null]) {
    assert.equal((await send(never, { database, method: "DELETE", owner })).response.status, 204);
  }
  assert.equal(linksIn(database).length, 1);
});

test("a kept link that does not open counts as none", async () => {
  const database = await connected();
  const thief = "fedcba9876543210";
  database.sqlite.exec(`INSERT INTO canvas_links (owner_id, link) SELECT '${thief}', link FROM canvas_links`);
  const newKey = { CANVAS_LINK_KEY: Buffer.alloc(32, 8).toString("base64") };
  for (const options of [{ database, owner: thief }, { database, env: newKey }]) {
    assert.deepEqual(await state(options), { canConnect: true, school: null });
    const { code, logged } = await refusal(never, { ...options, body: KEPT });
    assert.equal(code, "not_connected");
    assert.deepEqual(logged, [JSON.stringify(["A kept Canvas link does not open", { reason: "CANVAS_LINK_KEY has changed, or the row has" }])]);
  }
  assert.deepEqual(await state({ database }), { canConnect: true, school: "school.instructure.com" });
});

test("without its key the server connects nothing and says so", async () => {
  const database = await connected();
  for (const env of [{}, { CANVAS_LINK_KEY: "replace_with_32_random_bytes" }]) {
    assert.deepEqual(await state({ database, env }), { canConnect: false, school: null });
    for (const body of [KEPT, { link: FEED }]) {
      const { code, message, status } = await refusal(never, { body, database, env });
      assert.deepEqual([status, code], [503, "cannot_connect"]);
      assert.match(message, /calendar file/);
    }
  }
  // A link from before can still be deleted.
  assert.equal((await send(never, { database, env: {}, method: "DELETE" })).response.status, 204);
  assert.deepEqual(linksIn(database), []);
});

test("when the storage fails, nothing is connected and the student learns it", async () => {
  // This database never got the table.
  const database = createFakeD1({ migratedBefore: "0008" });
  const attempts: Array<[string, SendOptions]> = [
    ["storage_unavailable", { method: "GET" }],
    ["storage_unavailable", { body: KEPT }],
    ["not_kept", {}],
    ["not_disconnected", { method: "DELETE" }],
  ];
  for (const [expected, options] of attempts) {
    const { code, logged, message, status } = await refusal(() => calendar(), { ...options, database });
    assert.deepEqual([status, code], [503, expected]);
    assert.match(message, /Try again in a minute/);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /no canvas_links table\. Apply the migrations/);
  }
});

test("a link counts as used when its calendar is read, at most once a day", async () => {
  const database = await connected();
  const usedAt = () => String(database.sqlite.prepare("SELECT used_at FROM canvas_links").get()?.used_at);
  const usedBefore = (modifier: string) => {
    database.sqlite.prepare("UPDATE canvas_links SET used_at = datetime('now', ?)").run(modifier);
    return usedAt();
  };
  const read = () => send(() => calendar(), { body: KEPT, database });

  const recent = usedBefore("-23 hours");
  await read();
  assert.equal(usedAt(), recent);
  const old = usedBefore("-25 hours");
  await state({ database });
  assert.equal(usedAt(), old, "a page load alone reads no calendar");
  await read();
  assert.ok(usedAt() > recent);

  // A mark that fails is no reason to keep the calendar from the student.
  usedBefore("-25 hours");
  database.sqlite.exec("CREATE TRIGGER busy BEFORE UPDATE ON canvas_links BEGIN SELECT RAISE(ABORT, 'busy'); END");
  const { logged, text } = await read();
  assert.equal(text, CALENDAR);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /Marking a Canvas link used failed/);
  // To connect again starts its year afresh.
  database.sqlite.exec("DROP TRIGGER busy");
  usedBefore("-25 hours");
  await send(() => calendar(), { database });
  assert.ok(usedAt() > recent);
});

test("a request with something else than a Canvas link is refused before anything is fetched", async () => {
  for (const body of [
    "",
    "{",
    "null",
    { link: 7 },
    { link: "" },
    { link: "https://school.instructure.com/calendar" },
    { link: "http://169.254.169.254/latest/meta-data" },
  ]) {
    const { code, status } = await refusal(never, { body });
    assert.deepEqual([status, code], [400, "not_canvas_link"], JSON.stringify(body));
  }
  const { code, status } = await refusal(never, { body: { link: `${FEED}?${"x".repeat(5_000)}` } });
  assert.deepEqual([status, code], [413, "request_too_large"]);
});

test("a page of another site can neither connect a calendar nor disconnect one", async () => {
  const database = await connected();
  const before = linksIn(database);
  for (const method of ["DELETE", "POST"] as const) {
    const { code, status } = await refusal(never, {
      database,
      headers: { origin: "https://elsewhere.example" },
      method,
    });
    assert.deepEqual([status, code], [403, "cross_site_request"]);
  }
  assert.deepEqual(linksIn(database), before);
});

test("a redirect is followed only to another Canvas calendar", async () => {
  const moved = FEED.replace("school.instructure.com", "canvas.school.edu");
  const followed = await send(({ url }) => url === moved ? calendar() : redirect(moved, 301));
  assert.equal(followed.text, CALENDAR);
  assert.deepEqual(followed.calls.map(({ url }) => url), [FEED, moved]);

  const relative = await send((_, index) => index === 0 ? redirect("/feeds/calendars/course_1.ics") : calendar());
  assert.equal(relative.calls[1].url, "https://school.instructure.com/feeds/calendars/course_1.ics");

  for (const location of ["https://school.instructure.com/login", "http://127.0.0.1/feeds/calendars/user_1.ics", "http://[", null]) {
    const { calls, code, status } = await refusal(() => redirect(location));
    assert.deepEqual([status, code, calls.length], [502, "link_refused", 1], String(location));
  }
});

test("redirects that lead on and on come to an end", async () => {
  const { calls, code, status } = await refusal((_, index) => redirect(`/feeds/calendars/user_${index}.ics`));
  assert.deepEqual([status, code, calls.length], [502, "link_refused", 4]);
});

test("a link that Canvas does not accept is told apart from a Canvas that does not answer", async () => {
  // Canvas answers 400 for a code it does not know.
  for (const answer of [400, 401, 403, 404, 410]) {
    const { code, logged, message, status } = await refusal(() => new Response("<html>", { status: answer }));
    assert.deepEqual([status, code], [502, "link_refused"], String(answer));
    assert.match(message, /Copy it again/);
    assert.deepEqual(logged, [JSON.stringify(["Canvas calendar feed failed", { reason: "status", status: answer }])]);
  }
  for (const answer of [429, 500, 502, 503]) {
    const { code, message, status } = await refusal(() => new Response("<html>", { status: answer }));
    assert.deepEqual([status, code], [503, "canvas_unavailable"], String(answer));
    assert.match(message, /Try again/);
  }
  const { code, logged, status } = await refusal(() => {
    throw new TypeError(`fetch failed for ${FEED}`);
  });
  assert.deepEqual([status, code], [503, "canvas_unavailable"]);
  assert.deepEqual(logged, [JSON.stringify(["Canvas calendar feed failed", { reason: "TypeError" }])]);
});

test("a Canvas that takes too long is given up", async () => {
  const { code, logged, status } = await refusal(
    ({ init }) => new Promise<Response>((_, reject) => {
      // The time limit alone would not keep Node waiting.
      const waiting = setTimeout(reject, 5_000, new Error("Canvas was not given up"));
      init.signal?.addEventListener("abort", () => {
        clearTimeout(waiting);
        reject(init.signal?.reason);
      });
    }),
    { timeoutMs: 50 },
  );
  assert.deepEqual([status, code], [503, "canvas_unavailable"]);
  assert.deepEqual(logged, [JSON.stringify(["Canvas calendar feed failed", { reason: "TimeoutError" }])]);
});

test("when the student goes away, so does the request to Canvas", async () => {
  const student = new AbortController();
  const { calls, logged } = await send(
    ({ init }) => new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      student.abort();
    }),
    { signal: student.signal },
  );
  assert.equal(calls[0].init.signal?.aborted, true);
  assert.deepEqual(logged, []);
});

test("a calendar that is far too large is cut off", async () => {
  let sent = 0;
  const { response, text } = await send(() => calendar(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(CALENDAR));
    },
    pull(controller) {
      sent += 1_000_000;
      controller.enqueue(new Uint8Array(1_000_000));
      // Without a limit this test should fail, not fill the memory.
      if (sent > 3 * LARGEST_CALENDAR) controller.close();
    },
  })));
  assert.equal(response.status, 200);
  assert.ok(text instanceof Error);
  assert.ok(sent <= LARGEST_CALENDAR + 3_000_000, String(sent));
});

test("one address can ask only so often in a minute, apart from its AI requests", async () => {
  const database = createFakeD1();
  for (let request = 0; request < FEED_REQUESTS_PER_MINUTE; request += 1) {
    assert.equal((await send(() => calendar(), { database })).response.status, 200);
  }
  const { calls, code, message, response, status } = await refusal(() => calendar(), { database });
  assert.deepEqual([status, code, calls.length], [429, "rate_limited", 0]);
  assert.match(message, /within a minute/);
  assert.ok(Number(response.headers.get("retry-after")) <= 60);
  assert.equal((await refusal(never, { body: KEPT, database })).code, "rate_limited");
  assert.equal((await send(() => calendar(), { address: "192.0.2.11", database })).response.status, 200);
  const rows = database.sqlite.prepare("SELECT address FROM ai_rate ORDER BY address").all();
  assert.deepEqual(rows.map((row) => String(row.address)), ["calendar 192.0.2.10", "calendar 192.0.2.11"]);
});

test("without a count of its requests the route fetches nothing", async () => {
  const { code, message, status } = await refusal(never, { database: null });
  assert.deepEqual([status, code], [503, "limit_unavailable"]);
  assert.match(message, /calendar/);
});
