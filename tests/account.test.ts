import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { D1Database } from "@cloudflare/workers-types";
import { keepCanvasLink, readCanvasLink } from "../db/canvas-links.ts";
import { readPlannerState, writePlannerState } from "../db/planner-state.ts";
import { setLoadLensRuntimeEnv } from "../db/runtime-env.ts";
import type { PlannerStateScope } from "../lib/loadlens/persistence.ts";
import {
  accountState,
  handleAccountAction,
  handleArrival,
  handleReturnFromGoogle,
  SIGN_INS_PER_MINUTE,
} from "../lib/server/account.ts";
import { canvasLinkKey, openLink, sealLink } from "../lib/server/canvas-link-key.ts";
import { googleClient } from "../lib/server/google.ts";
import { ownerOf } from "../lib/server/owner.ts";
import { hashOf } from "../lib/server/sign-in.ts";
import { brokenUpload } from "./helpers/broken-upload.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";
import { createGoogle, GOOGLE_SETTINGS, SAM, ZOE } from "./helpers/google.ts";
import { setFetchResponder } from "./helpers/network-guard.ts";

// Accounts (P12): a student signs in with Google, and finds their plans in every
// browser where they do. What matters most is that nobody gets into an account
// that is not theirs, and that no plan is lost on the way.

const ORIGIN = "https://loadlens.example";
const SETTINGS = { ...GOOGLE_SETTINGS, CANVAS_LINK_KEY: Buffer.alloc(32, 7).toString("base64") };
const LAPTOP = "aaaaaaaaaaaaaaaa-laptop";
const PHONE = "bbbbbbbbbbbbbbbb-phone";
const OWNER_COOKIE = "__Host-loadlens_owner";
const SIGN_IN_COOKIE = "__Host-loadlens_sign_in";
const TRIP_COOKIE = "__Host-loadlens_to_google";
/** Where a browser goes that is signed in now, on its way to the page. */
const ARRIVED = "/api/account/arrived";

let database: ReturnType<typeof createFakeD1>;
let logged: unknown[][];

beforeEach(() => {
  database = createFakeD1();
  setLoadLensRuntimeEnv({ DB: database as unknown as D1Database });
  logged = [];
  mock.method(console, "warn", (...values: unknown[]) => logged.push(values));
});

afterEach(() => {
  mock.restoreAll();
  setFetchResponder(null);
  setLoadLensRuntimeEnv({});
});

type Settings = Readonly<Record<string, string | undefined>>;

/** A browser with its cookies, as LoadLens meets it. */
function openBrowser(owner = LAPTOP, env: Settings = SETTINGS) {
  const cookies = new Map([[OWNER_COOKIE, owner]]);
  const request = (path: string, init: RequestInit = {}) =>
    new Request(new URL(path, ORIGIN), {
      ...init,
      headers: {
        "cf-connecting-ip": "192.0.2.10",
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
        ...init.headers,
      },
    });
  const learn = (response: Response) => {
    for (const header of response.headers.getSetCookie()) {
      const [, name, value, seconds] =
        /^([^=]+)=([^;]*); Path=\/; Max-Age=(\d+); HttpOnly; SameSite=Lax; Secure$/.exec(header) ?? assert.fail(header);
      if (seconds === "0") cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  };
  /** Sends a form of the page, and returns where the answer leads. */
  const act = async (action: string, fields: Record<string, string> = {}) => {
    const body = new URLSearchParams({ action, ...fields });
    const answer = learn(await handleAccountAction(
      request("/api/account", { method: "POST", body, headers: { origin: ORIGIN } }),
      env,
    ));
    assert.equal(answer.status, 303);
    assert.equal(answer.headers.get("cache-control"), "no-store");
    return answer.headers.get("location") ?? "";
  };
  /** What the page shows about the account. */
  const state = () => accountState(request("/api/opening"), env);
  /** Goes on from a sign-in to the page. */
  const arrive = async () => {
    const answer = await handleArrival(request(ARRIVED), env);
    assert.deepEqual([answer.status, answer.headers.get("location")], [303, "/"]);
    assert.equal(answer.headers.get("cache-control"), "no-store");
  };
  /** Comes back from Google, and returns where the answer leads. */
  const comeBack = async (url: string) => {
    const answer = learn(await handleReturnFromGoogle(request(url), env));
    assert.equal(answer.status, 303);
    assert.equal(answer.headers.get("cache-control"), "no-store");
    assert.equal(cookies.has(TRIP_COOKIE), false, "each way to Google ends here");
    return answer.headers.get("location") ?? "";
  };
  return {
    act,
    arrive,
    comeBack,
    cookies,
    ownerId: async () => (await ownerOf(request("/"))).ownerId,
    request,
    /** Signs in and follows the answer to the page. Returns where it led first. */
    async signIn(student: { email?: string; sub: string } = ZOE, google = createGoogle()) {
      setFetchResponder(google.answer);
      const next = await comeBack(google.choose(await act("sign-in"), student));
      if (next === ARRIVED) await arrive();
      return next;
    },
    state,
  };
}

const save = (ownerId: string, planner: PlannerStateScope, title: string) =>
  writePlannerState(ownerId, planner, 1, JSON.stringify({ title }), {
    replaces: null,
    revision: { page: `${title}-page`, save: 1 },
  });

/** What is saved for an owner, by its title. */
async function saved(ownerId: string, planner: PlannerStateScope) {
  const plan = await readPlannerState(ownerId, planner);
  return plan && (JSON.parse(plan.payload) as { title: string }).title;
}

async function connectCanvas(ownerId: string, link: string) {
  await keepCanvasLink(ownerId, await sealLink(link, ownerId, (await canvasLinkKey(SETTINGS))!));
}

async function connectedCanvas(ownerId: string) {
  const sealed = await readCanvasLink(ownerId);
  return sealed && openLink(sealed, ownerId, (await canvasLinkKey(SETTINGS))!);
}

const rowsIn = (table: string) => database.sqlite.prepare(`SELECT * FROM ${table}`).all();

test("signing in brings what the browser has saved into the account, and another browser opens it", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  await save(LAPTOP, "courses", "laptop courses");
  await connectCanvas(LAPTOP, "https://school.instructure.com/feeds/calendars/user_1.ics");

  const laptop = openBrowser(LAPTOP);
  assert.equal(await laptop.ownerId(), LAPTOP);
  assert.equal(await laptop.signIn(), ARRIVED);
  const account = await laptop.ownerId();
  assert.match(account, /^account:[0-9a-f-]{36}$/);
  assert.equal(await saved(account, "weekly"), "laptop week");
  assert.equal(await saved(account, "courses"), "laptop courses");
  assert.equal(await connectedCanvas(account), "https://school.instructure.com/feeds/calendars/user_1.ics");
  assert.equal(await saved(LAPTOP, "weekly"), null, "nothing stays behind for whoever uses this browser next");
  assert.equal(await readCanvasLink(LAPTOP), null);
  assert.deepEqual(await laptop.state(), { browserPlans: {}, canSignIn: true, email: ZOE.email });

  const phone = openBrowser(PHONE);
  assert.equal(await phone.signIn(), ARRIVED);
  assert.equal(await phone.ownerId(), account);
  assert.equal((await phone.state()).email, ZOE.email);

  const other = openBrowser("cccccccccccccccc-other");
  await other.signIn(SAM);
  assert.notEqual(await other.ownerId(), account);
  assert.equal(await saved(await other.ownerId(), "weekly"), null);
  assert.deepEqual(logged, []);
});

test("a plan of the account stays, and the browser's plan waits for the student's word", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  await connectCanvas(LAPTOP, "https://school.instructure.com/feeds/calendars/user_1.ics");
  const laptop = openBrowser(LAPTOP);
  await laptop.signIn();
  const account = await laptop.ownerId();

  await save(PHONE, "weekly", "phone week");
  await save(PHONE, "courses", "phone courses");
  await connectCanvas(PHONE, "https://school.instructure.com/feeds/calendars/user_2.ics");
  const phone = openBrowser(PHONE);
  await phone.signIn();
  assert.equal(await saved(account, "weekly"), "laptop week");
  assert.equal(await saved(account, "courses"), "phone courses", "the account had none");
  assert.equal(await connectedCanvas(account), "https://school.instructure.com/feeds/calendars/user_1.ics");
  assert.equal(await readCanvasLink(PHONE), null, "nobody would see on the page that this browser still has a link");

  const { browserPlans } = await phone.state();
  assert.deepEqual(Object.keys(browserPlans), ["weekly"]);
  assert.match(browserPlans.weekly ?? "", /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual((await laptop.state()).browserPlans, {}, "it is not this browser's");

  assert.equal(await phone.act("use-browser-plan", { planner: "weekly" }), "/");
  assert.equal(await saved(account, "weekly"), "phone week");
  assert.equal(await saved(account, "courses"), "phone courses", "only the planner that was asked for");
  assert.deepEqual((await phone.state()).browserPlans, {});
  assert.equal(rowsIn("planner_states").length, 2);

  await save(PHONE, "weekly", "another phone week");
  assert.equal(await phone.act("delete-browser-plan", { planner: "weekly" }), "/");
  assert.equal(await saved(PHONE, "weekly"), null);
  assert.equal(await saved(account, "weekly"), "phone week");
});

test("a sign-in whose answer never arrives leaves the browser as it was, and the next one brings all along", async () => {
  await save(PHONE, "weekly", "phone week");
  await connectCanvas(PHONE, "https://school.instructure.com/feeds/calendars/user_2.ics");
  const phone = openBrowser(PHONE);
  const google = createGoogle();
  setFetchResponder(google.answer);
  const back = google.choose(await phone.act("sign-in"), ZOE);
  assert.equal((await handleReturnFromGoogle(phone.request(back), SETTINGS)).status, 303);

  // The student reloads, and Google takes the code only once.
  assert.equal(await phone.comeBack(back), "/?failed=sign-in");
  assert.equal((await phone.state()).email, null);
  assert.equal(await saved(await phone.ownerId(), "weekly"), "phone week", "nothing was changed, as the page says");
  assert.ok(await connectedCanvas(PHONE));

  await phone.signIn();
  const account = await phone.ownerId();
  assert.notEqual(account, PHONE);
  assert.equal(await saved(account, "weekly"), "phone week");
  assert.ok(await connectedCanvas(account));
});

test("only a sign-in brings along what a browser has saved, and not every page after it", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  const laptop = openBrowser(LAPTOP);
  await laptop.signIn();
  await save(PHONE, "weekly", "phone week");
  const phone = openBrowser(PHONE);
  await phone.signIn();
  // The student begins afresh in the account. The other week still waits for their word.
  database.sqlite.prepare("DELETE FROM planner_states WHERE owner_id = ?").run(await phone.ownerId());
  assert.deepEqual(Object.keys((await phone.state()).browserPlans), ["weekly"]);
  assert.equal(await saved(await phone.ownerId(), "weekly"), null);
  // Without a sign-in, the address alone does nothing.
  await openBrowser(PHONE).arrive();
  assert.equal(await saved(PHONE, "weekly"), "phone week");
});

test("only a browser that comes back from its own way to Google is signed in", async () => {
  const google = createGoogle();
  setFetchResponder(google.answer);
  const other = openBrowser(PHONE);
  const linkOfOther = google.choose(await other.act("sign-in"), SAM);

  const browser = openBrowser();
  assert.equal(await browser.comeBack(linkOfOther), "/?failed=sign-in", "it never went to Google");
  await browser.act("sign-in");
  assert.equal(await browser.comeBack(linkOfOther), "/?failed=sign-in", "another browser's state");
  const own = new URL(google.choose(await browser.act("sign-in"), ZOE));
  own.searchParams.delete("code");
  assert.equal(await browser.comeBack(own.href), "/?failed=sign-in", "no code");
  assert.deepEqual(google.exchanges, [], "Google is not even asked");
  assert.deepEqual(new Set(logged.map((line) => JSON.stringify(line))), new Set([
    JSON.stringify(["Signing in with Google failed", { reason: "not_begun_in_this_browser" }]),
  ]));

  const used = google.choose(await browser.act("sign-in"), ZOE);
  const trip = browser.cookies.get(TRIP_COOKIE) ?? "";
  assert.equal(await browser.comeBack(used), ARRIVED);
  const again = openBrowser(PHONE);
  again.cookies.set(TRIP_COOKIE, trip);
  assert.equal(await again.comeBack(used), "/?failed=sign-in", "a code works once");
  assert.deepEqual(logged.at(-1), ["Signing in with Google failed", { reason: "google_refused 400 invalid_grant" }]);

  assert.equal(await again.ownerId(), PHONE);
  assert.equal(again.cookies.has(SIGN_IN_COOKIE), false);
  assert.equal(rowsIn("sign_ins").length, 1);
});

test("an ID token that is not for this sign-in, or no answer at all, signs nobody in", async () => {
  const reasons = async (answers: Parameters<typeof createGoogle>[0]) => {
    const browser = openBrowser();
    logged.length = 0;
    assert.equal(await browser.signIn(ZOE, createGoogle(answers)), "/?failed=sign-in");
    assert.equal(await browser.ownerId(), LAPTOP);
    assert.equal(logged.length, 1);
    return (logged[0][1] as { reason: string }).reason;
  };
  for (const claims of [
    { aud: "another-app.apps.googleusercontent.com" },
    { iss: "https://accounts.example" },
    { nonce: "from another sign-in" },
    { nonce: undefined },
    { exp: Math.floor(Date.now() / 1_000) - 1 },
    { exp: undefined },
  ]) {
    assert.equal(await reasons({ claims }), "id_token_not_for_this_sign_in", JSON.stringify(claims));
  }
  for (const sub of [undefined, "", 5]) {
    assert.equal(await reasons({ claims: { sub } }), "id_token_without_account", String(sub));
  }
  for (const answer of [{}, { id_token: "no.token" }, { id_token: "a.b.c" }, null, []]) {
    assert.equal(await reasons({ response: () => Response.json(answer) }), "id_token_unreadable", JSON.stringify(answer));
  }
  assert.equal(
    await reasons({ response: () => new Response("<html>Sorry</html>", { status: 502 }) }),
    "google_refused 502 undefined",
  );
  assert.equal(
    await reasons({ response: () => Response.json({ error: "invalid_client" }, { status: 401 }) }),
    "google_refused 401 invalid_client",
  );
  assert.equal(await reasons({ response: () => Promise.reject(new TypeError("fetch failed")) }), "fetch failed");
  assert.deepEqual([rowsIn("accounts"), rowsIn("sign_ins")], [[], []]);

  // Google writes its name both ways, and need not give an address.
  const browser = openBrowser();
  assert.equal(await browser.signIn({ sub: ZOE.sub }, createGoogle({ claims: { iss: "accounts.google.com" } })), ARRIVED);
  assert.equal((await browser.state()).email, "");
});

test("a student who cancels at Google comes back as before, and one whom Google refuses learns of it", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  const google = createGoogle();
  const browser = openBrowser();
  assert.equal(await browser.comeBack(google.cancel(await browser.act("sign-in"))), "/");
  assert.deepEqual([await browser.ownerId(), await saved(LAPTOP, "weekly"), logged], [LAPTOP, "laptop week", []]);

  assert.equal(await browser.comeBack("/api/account/callback?error=server_error"), "/?failed=sign-in");
  assert.deepEqual(logged, [["Signing in with Google failed", { reason: "google_answered server_error" }]]);
});

test("signing out ends the sign-in here, or everywhere, and keeps the account's plans", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  const [laptop, phone] = [openBrowser(LAPTOP), openBrowser(PHONE)];
  await laptop.signIn();
  await phone.signIn();
  const account = await laptop.ownerId();
  const old = laptop.cookies.get(SIGN_IN_COOKIE) ?? "";

  assert.equal(await laptop.act("sign-out"), "/");
  assert.equal(laptop.cookies.has(SIGN_IN_COOKIE), false);
  assert.equal(await laptop.ownerId(), LAPTOP);
  assert.equal(await saved(LAPTOP, "weekly"), null, "nothing of the account stays in the browser");
  laptop.cookies.set(SIGN_IN_COOKIE, old);
  assert.equal(await laptop.ownerId(), LAPTOP, "a copy of the cookie opens nothing any more");
  assert.deepEqual(await laptop.state(), { browserPlans: {}, canSignIn: true, email: null });
  assert.equal(await phone.ownerId(), account);

  await laptop.signIn();
  assert.equal(await laptop.ownerId(), account, "the same account as before");
  assert.equal(await phone.act("sign-out-everywhere"), "/");
  assert.deepEqual([await laptop.ownerId(), await phone.ownerId()], [LAPTOP, PHONE]);
  assert.equal(await saved(account, "weekly"), "laptop week");
  assert.equal(rowsIn("sign_ins").length, 0);

  await laptop.signIn();
  await laptop.signIn(SAM);
  assert.equal(rowsIn("sign_ins").length, 1, "a new sign-in ends this browser's last one");
});

test("deleting an account deletes all that is saved in it, and nobody else's", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  await save(LAPTOP, "courses", "laptop courses");
  await connectCanvas(LAPTOP, "https://school.instructure.com/feeds/calendars/user_1.ics");
  await save(PHONE, "weekly", "phone week");
  const [laptop, phone, other] = [openBrowser(LAPTOP), openBrowser(PHONE), openBrowser("cccccccccccccccc-other")];
  await laptop.signIn();
  await phone.signIn();
  await save("cccccccccccccccc-other", "weekly", "other week");
  await other.signIn(SAM);
  const account = await laptop.ownerId();

  assert.equal(await laptop.act("delete-account"), "/");
  assert.deepEqual([await laptop.ownerId(), await phone.ownerId()], [LAPTOP, PHONE]);
  assert.deepEqual(
    [await saved(account, "weekly"), await saved(account, "courses"), await readCanvasLink(account)],
    [null, null, null],
  );
  assert.equal(await saved(PHONE, "weekly"), "phone week", "it was never in the account");
  assert.equal(await saved(await other.ownerId(), "weekly"), "other week");
  assert.equal(rowsIn("accounts").length, 1);

  // A link that could not move with the student's plans is deleted with the account all the same.
  await laptop.signIn();
  await connectCanvas(LAPTOP, "https://school.instructure.com/feeds/calendars/user_1.ics");
  await laptop.act("delete-account");
  assert.equal(await readCanvasLink(LAPTOP), null);

  await laptop.signIn();
  assert.notEqual(await laptop.ownerId(), account, "a new account begins empty");
  assert.equal(await phone.ownerId(), PHONE, "and an old sign-in does not open it");
});

test("the database holds no address and no token, and no owner id or hash opens an account", async () => {
  const laptop = openBrowser(LAPTOP);
  await save(LAPTOP, "weekly", "laptop week");
  await laptop.signIn();
  const account = await laptop.ownerId();
  const cookie = laptop.cookies.get(SIGN_IN_COOKIE) ?? "";
  const [token] = cookie.split(".");
  assert.match(token, /^[0-9a-f]{64}$/);

  const tables = (database.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all())
    .map(({ name }) => rowsIn(String(name)));
  const stored = JSON.stringify(tables);
  assert.ok(stored.includes(ZOE.sub) && stored.includes(await hashOf(token)));
  for (const secret of [token, ZOE.email, encodeURIComponent(ZOE.email), "school.example", "a-secret-for-tests"]) {
    assert.ok(!stored.includes(secret), secret);
  }

  const stranger = openBrowser(PHONE);
  for (const [name, value] of [
    [OWNER_COOKIE, account],
    [OWNER_COOKIE, encodeURIComponent(account)],
    [SIGN_IN_COOKIE, account],
    [SIGN_IN_COOKIE, `${await hashOf(token)}.zoe`],
    [SIGN_IN_COOKIE, `${token.toUpperCase()}.zoe`],
    [SIGN_IN_COOKIE, `${token}.%`],
    [SIGN_IN_COOKIE, token],
  ]) {
    stranger.cookies.clear();
    stranger.cookies.set(name, value);
    assert.notEqual(await stranger.ownerId(), account, `${name}=${value}`);
  }
  stranger.cookies.set(SIGN_IN_COOKIE, `${token}.x; ${SIGN_IN_COOKIE}=${token}.y`);
  assert.notEqual(await stranger.ownerId(), account, "two cookies of one name");
});

test("a sign-in lasts a year from the last visit, and one that has ended leaves the browser", async () => {
  const laptop = openBrowser(LAPTOP);
  await laptop.signIn();
  const signIn = laptop.cookies.get(SIGN_IN_COOKIE);
  const cookies = async (renew: boolean) => (await ownerOf(laptop.request("/"), { renew })).cookies;
  assert.deepEqual(await cookies(false), []);
  assert.deepEqual(await cookies(true), [
    `${SIGN_IN_COOKIE}=${signIn}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure`,
  ]);

  const marks = () => [...rowsIn("accounts"), ...rowsIn("sign_ins")].map(({ used_at }) => String(used_at));
  const age = (time: string) => database.sqlite.exec(
    `UPDATE accounts SET used_at = datetime('now', '${time}'); UPDATE sign_ins SET used_at = datetime('now', '${time}')`,
  );
  age("-20 hours");
  const before = marks();
  await laptop.ownerId();
  assert.deepEqual(marks(), before, "at most one mark a day");
  const isNew = (mark: string) => Date.now() - Date.parse(`${mark}Z`) < 60_000;
  age("-300 days");
  await laptop.ownerId();
  assert.deepEqual(marks().map(isNew), [true, true]);
  // An old account may not go the day after somebody has signed in to it again.
  age("-365 days");
  await openBrowser(PHONE).signIn();
  assert.deepEqual(marks().map(isNew), [true, false, true]);

  // The mark is not worth a student's plan.
  age("-300 days");
  database.sqlite.exec("CREATE TRIGGER busy BEFORE UPDATE ON accounts BEGIN SELECT RAISE(ABORT, 'busy'); END");
  assert.match(await laptop.ownerId(), /^account:/);
  assert.equal(logged[0][0], "Marking an account used failed");

  database.sqlite.exec("DELETE FROM sign_ins");
  assert.deepEqual(await cookies(true), [
    `${OWNER_COOKIE}=${LAPTOP}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure`,
    `${SIGN_IN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax; Secure`,
  ]);
});

test("without Google's settings nobody can sign in, and whoever is signed in stays so", async () => {
  for (const settings of [
    {},
    { ...GOOGLE_SETTINGS, GOOGLE_CLIENT_ID: " " },
    { ...GOOGLE_SETTINGS, GOOGLE_CLIENT_SECRET: undefined },
    { ...GOOGLE_SETTINGS, GOOGLE_CLIENT_ID: "replace_with_your_google_client_id" },
    { ...GOOGLE_SETTINGS, GOOGLE_CLIENT_SECRET: "replace_with_your_google_client_secret" },
  ]) {
    assert.equal(googleClient(settings), null, JSON.stringify(settings));
    const browser = openBrowser(LAPTOP, settings);
    assert.deepEqual(await browser.state(), { browserPlans: {}, canSignIn: false, email: null });
    assert.equal(await browser.act("sign-in"), "/?failed=sign-in");
    assert.equal(browser.cookies.has(TRIP_COOKIE), false);
  }
  const signedIn = openBrowser();
  await signedIn.signIn();
  assert.deepEqual(await accountState(signedIn.request("/"), {}), {
    browserPlans: {}, canSignIn: false, email: ZOE.email,
  });
});

test("a form of another site does nothing, and neither does one that LoadLens does not have", async () => {
  await save(LAPTOP, "weekly", "laptop week");
  const browser = openBrowser();
  await browser.signIn();
  const send = (body: BodyInit, headers: Record<string, string> = { origin: ORIGIN }) =>
    handleAccountAction(browser.request("/api/account", { method: "POST", body, headers }), SETTINGS);

  const crossSite = await send(new URLSearchParams({ action: "delete-account" }), { origin: "https://evil.example" });
  assert.equal(crossSite.status, 403);
  for (const body of [
    "",
    "action=",
    "action=become-admin",
    "action=use-browser-plan",
    "action=delete-browser-plan&planner=everything",
  ]) {
    assert.equal((await send(body)).status, 400, body);
  }
  assert.equal((await send(`action=delete-account&padding=${"x".repeat(1_000)}`)).status, 413);
  const upload = { ...brokenUpload("action=delete-account"), headers: { origin: ORIGIN }, method: "POST" };
  assert.equal((await handleAccountAction(browser.request("/api/account", upload), SETTINGS)).status, 400);
  assert.equal(await saved(await browser.ownerId(), "weekly"), "laptop week");

  const signedOut = openBrowser(PHONE);
  await save(PHONE, "weekly", "phone week");
  for (const action of ["delete-account", "sign-out", "sign-out-everywhere"]) {
    assert.equal(await signedOut.act(action), "/", action);
  }
  for (const action of ["use-browser-plan", "delete-browser-plan"]) {
    assert.equal(await signedOut.act(action, { planner: "weekly" }), "/", action);
  }
  assert.equal(await saved(PHONE, "weekly"), "phone week");
  assert.equal(await saved(await browser.ownerId(), "weekly"), "laptop week");
});

test("one network can only ask Google so often in a minute", async ({ mock }) => {
  // A minute that turned while the test runs would start the count again.
  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const google = createGoogle();
  setFetchResponder(google.answer);
  const answers: string[] = [];
  for (let sent = 0; sent <= SIGN_INS_PER_MINUTE; sent += 1) {
    const browser = openBrowser(`${"d".repeat(16)}-${sent}`);
    answers.push(await browser.comeBack(google.choose(await browser.act("sign-in"), ZOE)));
  }
  assert.equal(answers.pop(), "/?failed=sign-in");
  assert.deepEqual(answers, Array(SIGN_INS_PER_MINUTE).fill(ARRIVED));
  assert.equal(google.exchanges.length, SIGN_INS_PER_MINUTE);
});

test("when storage fails the student hears of it, and nothing is half done", async () => {
  const fail = (event: string, table: string) => database.sqlite.exec(
    `CREATE TRIGGER busy BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT, 'busy'); END`,
  );
  const recover = () => database.sqlite.exec("DROP TRIGGER busy");
  await save(LAPTOP, "weekly", "laptop week");
  await connectCanvas(LAPTOP, "https://school.instructure.com/feeds/calendars/user_1.ics");
  const laptop = openBrowser();

  fail("INSERT", "sign_ins");
  assert.equal(await laptop.signIn(), "/?failed=sign-in");
  assert.equal(await saved(LAPTOP, "weekly"), "laptop week");
  recover();

  fail("UPDATE", "planner_states");
  assert.equal(await laptop.signIn(), ARRIVED, "the student is signed in all the same");
  const account = await laptop.ownerId();
  assert.deepEqual(Object.keys((await laptop.state()).browserPlans), ["weekly"], "and the page offers the plan");
  assert.ok(await connectedCanvas(account), "one failure does not keep the rest behind");
  assert.equal(logged.at(-1)?.[0], "Moving what a browser saved into an account failed");
  assert.equal(await laptop.act("use-browser-plan", { planner: "weekly" }), "/?failed=use-browser-plan");
  recover();
  assert.equal(await laptop.act("use-browser-plan", { planner: "weekly" }), "/");

  fail("DELETE", "accounts");
  assert.equal(await laptop.act("delete-account"), "/?failed=delete-account");
  recover();
  assert.equal(await laptop.ownerId(), account);
  assert.equal(await saved(account, "weekly"), "laptop week", "all of the account or nothing");
  assert.ok(await connectedCanvas(account));

  fail("DELETE", "sign_ins");
  assert.equal(await laptop.act("sign-out-everywhere"), "/?failed=sign-out-everywhere");
  assert.equal(await laptop.ownerId(), account);
  assert.equal(await laptop.act("sign-out"), "/", "this browser forgets its cookie all the same");
  assert.equal(await laptop.ownerId(), LAPTOP);
  recover();

  await laptop.signIn();
  setLoadLensRuntimeEnv({});
  await assert.rejects(laptop.ownerId(), /storage is unavailable/, "and never falls back to the browser's own plan");
  assert.equal((await laptop.state()).email, ZOE.email);
  await laptop.arrive();
});

test("nothing that a student or Google keeps secret is logged", async () => {
  const browser = openBrowser();
  await browser.signIn(ZOE, createGoogle({ response: () => Response.json({ error: "invalid_grant" }, { status: 400 }) }));
  await browser.signIn(ZOE, createGoogle({ claims: { aud: "another" } }));
  database.sqlite.exec("DROP TABLE sign_ins");
  await browser.signIn();
  const log = JSON.stringify(logged);
  assert.equal(logged.length, 3);
  assert.match(log, /the database has no sign_ins table/);
  for (const secret of ["4/code-1", "a-secret-for-tests", "ya29", ZOE.email, ZOE.sub]) {
    assert.ok(!log.includes(secret), secret);
  }
});
