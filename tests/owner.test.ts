import assert from "node:assert/strict";
import test from "node:test";
import { ownerFromRequest } from "../lib/server/owner.ts";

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
  const owner = ownerFromRequest(from("https://loadlens.example"));
  const match = SECURE_COOKIE.exec(owner.setCookie ?? "");
  assert.ok(match, owner.setCookie ?? "no cookie");
  assert.equal(match[1], owner.ownerId);
});

test("on https a valid __Host- owner cookie is kept", () => {
  const owner = ownerFromRequest(
    from("https://loadlens.example", "theme=dark; __Host-loadlens_owner=0123456789abcdef-valid"),
  );
  assert.equal(owner.ownerId, "0123456789abcdef-valid");
  assert.equal(owner.setCookie, null);
});

test("on https a plain owner cookie is ignored, because another site could have set it", () => {
  const owner = ownerFromRequest(from("https://loadlens.example", "loadlens_owner=0123456789abcdef-plant"));
  assert.notEqual(owner.ownerId, "0123456789abcdef-plant");
  assert.match(owner.setCookie ?? "", SECURE_COOKIE);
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
    const owner = ownerFromRequest(from(origin, cookie));
    assert.ok(!["aaaaaaaaaaaaaaaa-one", "bbbbbbbbbbbbbbbb-two"].includes(owner.ownerId), origin);
    assert.match(owner.setCookie ?? "", pattern, origin);
  }
});

test("on plain http, as in local development, the cookie keeps its plain name", () => {
  const fresh = ownerFromRequest(from("http://localhost"));
  assert.match(fresh.setCookie ?? "", PLAIN_COOKIE);
  const kept = ownerFromRequest(from("http://localhost", "loadlens_owner=0123456789abcdef-valid"));
  assert.equal(kept.ownerId, "0123456789abcdef-valid");
  assert.equal(kept.setCookie, null);
});

test("asked to renew, a valid owner cookie is sent again for another year", () => {
  const secure = ownerFromRequest(
    from("https://loadlens.example", "__Host-loadlens_owner=0123456789abcdef-valid"),
    { renew: true },
  );
  assert.equal(secure.ownerId, "0123456789abcdef-valid");
  assert.equal(SECURE_COOKIE.exec(secure.setCookie ?? "")?.[1], "0123456789abcdef-valid");
  const plain = ownerFromRequest(from("http://localhost", "loadlens_owner=0123456789abcdef-valid"), { renew: true });
  assert.equal(PLAIN_COOKIE.exec(plain.setCookie ?? "")?.[1], "0123456789abcdef-valid");
});
