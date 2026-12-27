import assert from "node:assert/strict";
import test from "node:test";
import { askBuiltSite, headerRules } from "./helpers/built-site.ts";
import { createFakeD1 } from "./helpers/fake-d1.ts";

// Every answer of LoadLens carries the same security headers: the worker's own
// answers (lib/server/security-headers.ts) and the files that Cloudflare serves
// without it (build/headers.ts). These tests ask the built site, so run
// `pnpm build` first.

const SECURITY_HEADERS = {
  "content-security-policy": [
    "default-src 'none'",
    "connect-src 'self'",
    "img-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "form-action 'self' https://accounts.google.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join("; "),
  "referrer-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

function ask(path: string, init?: RequestInit): Promise<Response> {
  return askBuiltSite(new Request(`https://loadlens.example${path}`, init), { DB: createFakeD1() });
}

function securityHeadersOf(headers: Headers) {
  return Object.fromEntries(Object.keys(SECURITY_HEADERS).map((name) => [name, headers.get(name)]));
}

const ANSWERS: Array<{ what: string; path: string; init?: RequestInit; status: number }> = [
  { what: "the page", path: "/", status: 200 },
  { what: "the saved week", path: "/api/planner-state?scope=weekly", status: 200 },
  {
    what: "a refusal",
    path: "/api/claude/task-draft",
    init: { method: "POST", headers: { origin: "https://elsewhere.example" }, body: "{}" },
    status: 403,
  },
  { what: "an address that is not there", path: "/nothing-here", status: 404 },
  { what: "a redirect", path: "/api/account/arrived", status: 303 },
];

for (const { what, path, init, status } of ANSWERS) {
  test(`security headers: ${what} carries them`, async () => {
    const response = await ask(path, init);
    assert.equal(response.status, status);
    assert.deepEqual(securityHeadersOf(response.headers), SECURITY_HEADERS);
  });
}

test("security headers: an answer keeps its body and its own headers", async () => {
  const saved = await ask("/api/planner-state?scope=weekly");
  assert.match(saved.headers.get("set-cookie") ?? "", /^__Host-loadlens_owner=/);
  assert.equal(typeof (await saved.json()), "object");
});

test("security headers: every file that Cloudflare serves without the worker carries them", async () => {
  assert.deepEqual((await headerRules()).get("/*"), SECURITY_HEADERS);
});
