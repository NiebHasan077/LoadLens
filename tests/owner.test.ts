import assert from "node:assert/strict";
import test from "node:test";
import { browserOf, isUnknown } from "../lib/server/owner.ts";
import { randomToken, signInCookie } from "../lib/server/sign-in.ts";

// The owner cookie (H5, H18). On https it carries the __Host- prefix, so no
// other site, not even one under the same parent domain, can plant an owner
// id that LoadLens would then save the student's data under.

const SECURE_COOKIE =
  /^__Host-loadlens_owner=([a-zA-Z0-9-]{16,64}); Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax; Secure$/;
const PLAIN_COOKIE = /^loadlens_owner=([a-zA-Z0-9-]{16,64}); Path=\/; Max-Age=31536000; HttpOnly; SameSite=Lax$/;

function from(origin: string, cookie?: string) {
  return new Request(`${origin}/api/planner-state?scope=weekly`, {
    headers: cookie === undefined ? {} : { cookie },
  });
}

test("on https a new browser gets a __Host- owner cookie", () => {
  const owner = browserOf(from("https://loadlens.example"));
  const match = SECURE_COOKIE.exec(owner.cookies.join());
  assert.ok(match, owner.cookies.join() || "no cookie");
  assert.equal(match[1], owner.ownerId);
});

test("on https a valid __Host- owner cookie is kept", () => {
  const owner = browserOf(
    from("https://loadlens.example", "theme=dark; __Host-loadlens_owner=0123456789abcdef-valid"),
  );
  assert.equal(owner.ownerId, "0123456789abcdef-valid");
  assert.deepEqual(owner.cookies, []);
});

test("on https a plain owner cookie is ignored, because another site could have set it", () => {
  const owner = browserOf(from("https://loadlens.example", "loadlens_owner=0123456789abcdef-plant"));
  assert.notEqual(owner.ownerId, "0123456789abcdef-plant");
  assert.match(owner.cookies.join(), SECURE_COOKIE);
});

test("two owner cookies are treated like a malformed one", () => {
  for (const [origin, cookie, pattern] of [
    ["http://localhost", "loadlens_owner=aaaaaaaaaaaaaaaa-one; loadlens_owner=bbbbbbbbbbbbbbbb-two", PLAIN_COOKIE],
    [
      "https://loadlens.example",
      "__Host-loadlens_owner=aaaaaaaaaaaaaaaa-one; __Host-loadlens_owner=bbbbbbbbbbbbbbbb-two",
      SECURE_COOKIE,
    ],
  ] as const) {
    const owner = browserOf(from(origin, cookie));
    assert.ok(!["aaaaaaaaaaaaaaaa-one", "bbbbbbbbbbbbbbbb-two"].includes(owner.ownerId), origin);
    assert.match(owner.cookies.join(), pattern, origin);
  }
});

test("on plain http, as in local development, the cookie keeps its plain name", () => {
  const fresh = browserOf(from("http://localhost"));
  assert.match(fresh.cookies.join(), PLAIN_COOKIE);
  const kept = browserOf(from("http://localhost", "loadlens_owner=0123456789abcdef-valid"));
  assert.equal(kept.ownerId, "0123456789abcdef-valid");
  assert.deepEqual(kept.cookies, []);
});

test("asked to renew, a valid owner cookie is sent again for another year", () => {
  const secure = browserOf(
    from("https://loadlens.example", "__Host-loadlens_owner=0123456789abcdef-valid"),
    { renew: true },
  );
  assert.equal(secure.ownerId, "0123456789abcdef-valid");
  assert.equal(SECURE_COOKIE.exec(secure.cookies.join())?.[1], "0123456789abcdef-valid");
  const plain = browserOf(from("http://localhost", "loadlens_owner=0123456789abcdef-valid"), { renew: true });
  assert.equal(PLAIN_COOKIE.exec(plain.cookies.join())?.[1], "0123456789abcdef-valid");
});

test("a browser without a valid owner cookie is unknown, unless it is signed in", () => {
  const origin = "https://loadlens.example";
  const [signIn] = signInCookie(from(origin), { email: "sam@school.example", token: randomToken() }).split(";");
  for (const [cookie, expected] of [
    [undefined, true],
    ["__Host-loadlens_owner=too-short", true],
    ["__Host-loadlens_owner=0123456789abcdef-valid", false],
    [signIn, false],
  ] as const) {
    assert.equal(isUnknown(from(origin, cookie)), expected, cookie);
  }
});
