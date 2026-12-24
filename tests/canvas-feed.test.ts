import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { LARGEST_CALENDAR } from "../lib/loadlens/calendar-file.ts";
import { FEED_REQUESTS_PER_MINUTE, handleCanvasFeedRequest } from "../lib/server/canvas-feed.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { setFetchResponder } from "./helpers/network-guard.ts";

// The route that fetches a student's Canvas calendar for the browser. The link
// is a secret, so nothing may repeat, store or log it.

const SECRET = "user_Ab3dEf6hIj9kLm2n";
const FEED = `https://school.instructure.com/feeds/calendars/${SECRET}.ics`;
const CALENDAR = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Zoë\r\nEND:VCALENDAR\r\n";

type Call = { url: string; init: RequestInit };
type Answer = (call: Call, index: number) => Response | Promise<Response>;

const calendar = (body: BodyInit = CALENDAR) => new Response(body, { headers: { "content-type": "text/plain" } });
const redirect = (location: string | null, status = 302) =>
  new Response("<html>Moved</html>", { status, headers: location === null ? {} : { location } });

/** Sends a request to the route while `answer` stands in for Canvas. */
async function send(answer: Answer, options: {
  address?: string;
  body?: unknown;
  database?: ReturnType<typeof createFakeD1> | null;
  headers?: Record<string, string>;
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
  const body = "body" in options ? options.body : { link: FEED };
  const response = await handleCanvasFeedRequest(
    new Request("https://loadlens.example/api/canvas-feed", {
      method: "POST",
      headers: { "cf-connecting-ip": options.address ?? "192.0.2.10", ...options.headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
      signal: options.signal,
    }),
    {
      d1: options.database === null ? undefined : options.database ?? createFakeD1(),
      timeoutMs: options.timeoutMs,
    },
  );
  const text = await response.text().catch((error: unknown) => error as Error);
  for (const method of console_) method.mock.restore();
  setFetchResponder(null);
  const said = JSON.stringify([...response.headers, typeof text === "string" ? text : text.message, logged]);
  assert.ok(!said.includes(SECRET), "the link was repeated");
  return { calls, logged, response, text };
}

/** The JSON of a refusal, which says what to do next. */
async function refusal(answer: Answer, options?: Parameters<typeof send>[1]) {
  const sent = await send(answer, options);
  assert.equal(sent.response.headers.get("cache-control"), "no-store");
  const { code, message } = JSON.parse(String(sent.text)) as { code: string; message: string };
  assert.equal(typeof message, "string");
  return { ...sent, code, message, status: sent.response.status };
}

test("the calendar behind the link reaches the browser as it is, and is kept nowhere", async () => {
  const database = createFakeD1();
  const { calls, logged, response, text } = await send(() => calendar(), {
    database,
    headers: { cookie: "loadlens_owner=0123456789abcdef", "user-agent": "The student's browser" },
  });
  assert.equal(response.status, 200);
  assert.equal(text, CALENDAR);
  assert.equal(response.headers.get("content-type"), "text/calendar; charset=utf-8");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");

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
  const stored = tables.map(({ name }) => database.sqlite.prepare(`SELECT * FROM "${name}"`).all());
  assert.ok(!JSON.stringify(stored).includes("school"));
});

test("a request that names no Canvas link is refused before anything is fetched", async () => {
  const never: Answer = () => assert.fail("nothing may be fetched");
  for (const body of [
    "",
    "{",
    "null",
    '"text"',
    {},
    { link: 7 },
    { link: "https://school.instructure.com/calendar" },
    { link: "http://169.254.169.254/latest/meta-data" },
  ]) {
    const { code, status } = await refusal(never, { body });
    assert.deepEqual([status, code], [400, "not_canvas_link"], JSON.stringify(body));
  }
  const { code, status } = await refusal(never, { body: { link: `${FEED}?${"x".repeat(5_000)}` } });
  assert.deepEqual([status, code], [413, "request_too_large"]);
});

test("a page of another site cannot use the route", async () => {
  const { code, status } = await refusal(() => assert.fail("nothing may be fetched"), {
    headers: { origin: "https://elsewhere.example" },
  });
  assert.deepEqual([status, code], [403, "cross_site_request"]);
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
  assert.equal((await send(() => calendar(), { address: "192.0.2.11", database })).response.status, 200);
  const rows = database.sqlite.prepare("SELECT address FROM ai_rate ORDER BY address").all();
  assert.deepEqual(rows.map((row) => String(row.address)), ["calendar 192.0.2.10", "calendar 192.0.2.11"]);
});

test("without a count of its requests the route fetches nothing", async () => {
  const { code, message, status } = await refusal(() => assert.fail("nothing may be fetched"), { database: null });
  assert.deepEqual([status, code], [503, "limit_unavailable"]);
  assert.match(message, /calendar/);
});
