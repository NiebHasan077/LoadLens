import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { canvasLinkKey, openLink, sealLink } from "../lib/server/canvas-link-key.ts";

// The link to a student's Canvas calendar is stored only encrypted. These
// tests cover the encryption and the setting that holds its key.

const LINK = "https://school.instructure.com/feeds/calendars/user_Ab3dEf6hIj9kLm2n.ics";
const OWNER = "0123456789abcdef";

function setting(byte: number, length = 32) {
  return { CANVAS_LINK_KEY: Buffer.alloc(length, byte).toString("base64") };
}

async function keyOf(env: { CANVAS_LINK_KEY: string }) {
  const key = await canvasLinkKey(env);
  assert.ok(key);
  return key;
}

test("a sealed link shows nothing of itself, and opens again for its owner", async () => {
  const key = await keyOf(setting(7));
  const sealed = await sealLink(LINK, OWNER, key);
  const bytes = Buffer.from(sealed, "base64").toString("latin1");
  for (const part of ["school", "instructure", "user_", OWNER]) {
    assert.ok(!sealed.includes(part) && !bytes.includes(part), part);
  }
  assert.equal(await openLink(sealed, OWNER, key), LINK);
  // The setting is read again for each request.
  assert.equal(await openLink(sealed, OWNER, await keyOf(setting(7))), LINK);
  // Two rows with the same link do not look the same.
  assert.notEqual(await sealLink(LINK, OWNER, key), sealed);
});

test("a sealed link opens for nobody else, with no other key, and not once it was changed", async () => {
  const key = await keyOf(setting(7));
  const sealed = await sealLink(LINK, OWNER, key);
  assert.equal(await openLink(sealed, "fedcba9876543210", key), null);
  assert.equal(await openLink(sealed, OWNER, await keyOf(setting(8))), null);
  const bytes = Buffer.from(sealed, "base64");
  for (let index = 0; index < bytes.length; index += 1) {
    const changed = Buffer.from(bytes);
    changed[index] ^= 1;
    assert.equal(await openLink(changed.toString("base64"), OWNER, key), null, `byte ${index}`);
  }
  for (const text of ["", "AAAA", "not base64!", LINK, sealed.slice(0, 20)]) {
    assert.equal(await openLink(text, OWNER, key), null, text);
  }
});

test("the key is 32 bytes in base64, and without one nothing can be sealed", async () => {
  const warn = mock.method(console, "warn", () => {});
  try {
    const { CANVAS_LINK_KEY: usable } = setting(7);
    assert.ok(await canvasLinkKey({ CANVAS_LINK_KEY: ` ${usable}\n` }));

    for (const CANVAS_LINK_KEY of [undefined, "", "  ", "replace_with_32_random_bytes"]) {
      assert.equal(await canvasLinkKey({ CANVAS_LINK_KEY }), null, String(CANVAS_LINK_KEY));
    }
    assert.equal(warn.mock.callCount(), 0, "a feature that is not set up is no problem");

    // An owner who has set a key should learn why it does not work, and the log should not learn the key.
    const unusable = [setting(7, 16), setting(7, 33), { CANVAS_LINK_KEY: "correct horse battery staple" }];
    for (const [index, env] of unusable.entries()) {
      assert.equal(await canvasLinkKey(env), null, env.CANVAS_LINK_KEY);
      assert.equal(warn.mock.callCount(), index + 1);
      const logged = JSON.stringify(warn.mock.calls[index].arguments);
      assert.match(logged, /CANVAS_LINK_KEY.*32 bytes/);
      assert.ok(!logged.includes(env.CANVAS_LINK_KEY));
    }
  } finally {
    warn.mock.restore();
  }
});
