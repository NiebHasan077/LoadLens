import assert from "node:assert/strict";
import test from "node:test";
import { browserValue } from "../app/browser-value.ts";

// The browser's own objects, as far as a kept value uses them.
function withBrowser(localStorage: Pick<Storage, "getItem" | "removeItem" | "setItem">) {
  const window = new EventTarget();
  Object.assign(globalThis, { window });
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: localStorage });
  return window;
}

test("a kept value is there on the next page, and a change reaches this one from any tab", () => {
  const stored = new Map<string, string>();
  const window = withBrowser({
    getItem: (key) => stored.get(key) ?? null,
    removeItem: (key) => void stored.delete(key),
    setItem: (key, value) => void stored.set(key, value),
  });
  const value = browserValue("a-key");
  const seen: Array<string | null> = [];
  const unsubscribe = value.subscribe(() => seen.push(value.read()));
  assert.equal(value.read(), null);
  value.keep("here");
  stored.set("a-key", "in another tab");
  window.dispatchEvent(new Event("storage"));
  value.keep(null);
  assert.deepEqual(seen, ["here", "in another tab", null]);
  assert.equal(stored.size, 0);

  value.keep("for the next page");
  assert.equal(browserValue("a-key").read(), "for the next page");
  unsubscribe();
  value.keep("unseen");
  window.dispatchEvent(new Event("storage"));
  assert.equal(seen.length, 4);
});

test("where the browser keeps nothing for the site, a value lasts until the page is left", () => {
  const refuse = () => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  };
  withBrowser({ getItem: refuse, removeItem: refuse, setItem: refuse });
  const value = browserValue("a-key");
  assert.equal(value.read(), null);
  value.keep("here");
  assert.equal(value.read(), "here");
  value.keep(null);
  assert.equal(value.read(), null);
});
