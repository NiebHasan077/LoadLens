import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { builtFile, builtText } from "./helpers/built-site.ts";

// The page is a file that the build has written, with the screen that everybody
// sees first. Cloudflare serves it without the worker. These tests read what is
// built, so run `pnpm build` first.

async function codeOf(folder: string) {
  const root = new URL(`../dist/${folder}/`, import.meta.url);
  const files = (await readdir(root, { recursive: true })).filter((name) => /\.m?js$/.test(name));
  assert.notEqual(files.length, 0);
  return (await Promise.all(files.map((name) => readFile(new URL(name, root), "utf8")))).join("\n");
}

test("the page shows the opening screen before any script has run", async () => {
  const page = await builtText("/index.html");
  assert.match(page, /<title>LoadLens — Student capacity planner<\/title>/);
  assert.match(page, /Is this week actually doable\?/);
  assert.match(page, /Opening your week…/);
  assert.match(page, /Loading saved data/);
  assert.match(page, /Weekly planner/);
  assert.match(page, /Course planner/);
  // Nobody has said yet what the student's date and time zone are, nor whether
  // a week is saved, so the page shows none.
  assert.doesNotMatch(page, /Your capacity map|day-track|Sample data|Load demo week/);
  assert.doesNotMatch(page, /September|America\/Chicago|Groceries/);
});

test("the page holds no script and no style of its own, only links to LoadLens's files", async () => {
  for (const name of ["/index.html", "/404.html"]) {
    const page = await builtText(name);
    assert.doesNotMatch(page, /<style|\sstyle=|\son[a-z]+=/i, name);
    for (const [, attributes, content] of page.matchAll(/<script([^>]*)>([^]*?)<\/script>/g)) {
      assert.match(attributes, /\ssrc="\/assets\/[^"]+\.js"/, name);
      assert.equal(content, "", name);
    }
    for (const [, address] of page.matchAll(/<link[^>]*\shref="([^"]+)"/g)) {
      assert.ok(await builtFile(address), `${name} links ${address}`);
    }
  }
});

test("the worker carries nothing that draws a page, and the browser gets nothing of the server", async () => {
  const worker = await codeOf("server");
  assert.match(worker, /ANTHROPIC_API_KEY/);
  assert.doesNotMatch(worker, /react\.(?:transitional\.)?element|__NEXT|vinext|Opening your week/);
  const browser = await codeOf("client");
  assert.match(browser, /Opening your week/);
  assert.doesNotMatch(browser, /ANTHROPIC_API_KEY|CANVAS_LINK_KEY|api\.anthropic\.com/);
});
