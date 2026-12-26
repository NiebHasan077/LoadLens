import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createFakeD1 } from "./helpers/fake-d1.ts";

// Every answer of LoadLens carries the same security headers: the worker's own
// answers (lib/server/security-headers.ts) and the files that Cloudflare serves
// without it (public/_headers). These tests ask the built worker and read the
// built files, so run `pnpm build` first.

const SECURITY_HEADERS = {
  "content-security-policy": "frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
  "referrer-policy": "same-origin",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

/** Asks the built worker with the bindings that wrangler.jsonc gives it: a database and nothing else. */
async function ask(path: string, init?: RequestInit): Promise<Response> {
  const { default: worker } = await import(new URL("../dist/server/index.js", import.meta.url).href);
  return worker.fetch(
    new Request(`https://loadlens.example${path}`, init),
    { DB: createFakeD1() },
    { waitUntil() {}, passThroughOnException() {} },
  );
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
  { what: "a redirect", path: "/_vinext/image?url=%2Ffavicon.svg&w=64&q=75", status: 302 },
];

for (const { what, path, init, status } of ANSWERS) {
  test(`security headers: ${what} carries them`, async () => {
    const response = await ask(path, init);
    assert.equal(response.status, status);
    assert.deepEqual(securityHeadersOf(response.headers), SECURITY_HEADERS);
  });
}

test("security headers: an answer keeps its body and its own headers", async () => {
  const page = await ask("/");
  assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(await page.text(), /<title>LoadLens/);

  const saved = await ask("/api/planner-state?scope=weekly");
  assert.match(saved.headers.get("set-cookie") ?? "", /^__Host-loadlens_owner=/);
  assert.equal(typeof (await saved.json()), "object");
});

/** The rules of a `_headers` file: the headers by the path that they are for. */
function headerRules(text: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> = {};
  for (const line of text.split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (/^\s/.test(line)) {
      const [name, ...value] = line.trim().split(":");
      current[name.toLowerCase()] = value.join(":").trim();
    } else {
      current = {};
      rules.set(line.trim(), current);
    }
  }
  return rules;
}

test("security headers: the files that Cloudflare serves without the worker carry them too", async () => {
  const rules = headerRules(await readFile(new URL("../dist/client/_headers", import.meta.url), "utf8"));
  assert.deepEqual(rules.get("/*"), SECURITY_HEADERS);
  // The names of these files change with their content, so a browser keeps them.
  assert.deepEqual(rules.get("/assets/*"), { "cache-control": "public, max-age=31536000, immutable" });
});

test("the image service of the starter template leads to LoadLens's own files only", async () => {
  // LoadLens has no use for it and gives the worker nothing that shrinks images.
  const own = await ask("/_vinext/image?url=%2Ffavicon.svg&w=64&q=75");
  assert.equal(own.headers.get("location"), "https://loadlens.example/favicon.svg");
  const foreign = await ask("/_vinext/image?url=https%3A%2F%2Felsewhere.example%2Fa.png&w=64&q=75");
  assert.equal(foreign.status, 400);
});
