import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import type { PersistenceStatus, Revision } from "../lib/loadlens/persistence.ts";
import { plannerStore } from "../lib/loadlens/planner-store.ts";
import { stubFetch, type CapturedCall } from "./helpers/provider-harness.ts";

// The saving of one planner on one open page, against a stubbed server. How
// the server decides which saves to refuse is tested with the built worker in
// rendered-planner-state.test.mts.

type Note = { note: string };
type Answer = Response | Error | Promise<Response>;

const LOADED: Revision = { page: "another-page", save: 4 };
const OWNER = "mark-of-the-owner";
const ok = () => Response.json({ saved: true });
const outdated = () => Response.json({ message: "A newer version is saved." }, { status: 409 });
const unavailable = () => Response.json({ message: "Storage is down." }, { status: 500 });
const cleared = () => new Response(null, { status: 204 });
const loadedNote = (note: string | null, { owner = OWNER, revision = LOADED } = {}) => () =>
  Response.json(note === null
    ? { owner, state: null, schemaVersion: null, revision: null }
    : { owner, state: { note }, schemaVersion: 1, revision });

/** An answer that is given when the test says so. */
function awaited() {
  let give: (response: Response) => void = () => undefined;
  const response = new Promise<Response>((resolve) => { give = resolve; });
  return { answer: () => response, give };
}

/** Lets every answer that has arrived be handled. */
async function settle() {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
}

/** A store whose requests get `answers` one after the other. `pass` moves the clock. */
async function openStore(t: TestContext, load: () => Answer, answers: Array<() => Answer> = []) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queue = [load, ...answers];
  const stub = stubFetch(async () => {
    const next = queue.shift();
    assert.ok(next, "the store sent a request the test does not expect");
    const answer = next();
    if (answer instanceof Error) throw answer;
    return answer;
  });
  t.after(() => stub.restore());

  const statuses: PersistenceStatus[] = [];
  const shown: Array<Note | null> = [];
  const store = plannerStore<Note>({
    initial: { note: "opening" },
    onStatus: (status) => statuses.push(status),
    scope: "weekly",
  });
  await store.load((state) => shown.push(state));
  const changes = () => stub.calls.filter(({ method }) => method !== "GET");
  return {
    shown,
    statuses,
    store,
    async pass(ms = 350) {
      t.mock.timers.tick(ms);
      await settle();
    },
    /** How often the store has read what is stored since its load. */
    looks: () => stub.calls.length - changes().length - 1,
    /** Whether each save or reset goes on when its page closes. */
    outlivesPage: () => changes().map(({ keepalive }) => keepalive),
    signals: () => stub.calls.map(({ signal }) => signal),
    /** What each save or reset sent. */
    sent: () => changes().map(({ body }) => body as CapturedCall["body"] & {
      state?: Note; revision?: Revision; replaces?: Revision | null;
    }),
  };
}

test("what was just loaded is not saved again, and a change is, in place of what was loaded", async (t) => {
  const { pass, sent, shown, statuses, store } = await openStore(t, loadedNote("stored"), [ok, ok]);
  assert.deepEqual(shown, [{ note: "stored" }]);
  store.save({ note: "stored" });
  await pass();
  assert.deepEqual(sent(), []);
  assert.deepEqual(statuses, ["saved"]);

  store.save({ note: "changed" });
  await pass();
  const [first] = sent();
  assert.deepEqual(first.state, { note: "changed" });
  assert.deepEqual(first.replaces, LOADED);
  assert.deepEqual(statuses, ["saved", "saving", "saved"]);

  // The next save replaces that one, under the same page name and a higher count.
  store.save({ note: "changed again" });
  await pass();
  const second = sent()[1];
  assert.deepEqual(second.replaces, first.revision);
  assert.equal(second.revision?.page, first.revision?.page);
  assert.ok((second.revision?.save ?? 0) > (first.revision?.save ?? 0));
});

test("with nothing stored, the state the planner opens with is not saved, but a change made while loading is", async (t) => {
  const { pass, sent, shown, store } = await openStore(t, loadedNote(null), [ok]);
  assert.deepEqual(shown, [null]);
  store.save({ note: "opening" });
  await pass();
  assert.deepEqual(sent(), []);

  store.save({ note: "changed" });
  await pass();
  assert.deepEqual(sent().map(({ replaces, state }) => [state, replaces]), [[{ note: "changed" }, null]]);
});

test("changes are saved once, a moment after the last of them, and not at all when they are undone by then", async (t) => {
  const { pass, sent, store } = await openStore(t, loadedNote("stored"), [ok]);
  store.save({ note: "one" });
  await pass(300);
  store.save({ note: "two" });
  await pass(300);
  assert.deepEqual(sent(), []);
  await pass(50);
  assert.deepEqual(sent().map(({ state }) => state), [{ note: "two" }]);

  store.save({ note: "three" });
  await pass(300);
  store.save({ note: "two" });
  await pass();
  assert.equal(sent().length, 1);
});

test("a change undone while its save is on the way is saved again", async (t) => {
  const first = awaited();
  const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [first.answer, ok]);
  store.save({ note: "changed" });
  await pass();
  store.save({ note: "stored" });
  await pass();
  assert.deepEqual(sent().map(({ state }) => state), [{ note: "changed" }, { note: "stored" }]);
  // The answer to the first save arrives last, and changes nothing.
  first.give(outdated());
  await settle();
  assert.deepEqual(statuses, ["saved", "saving", "saving", "saved"]);
});

test("after a save whose answer was lost, the next one still names what the page knows to be stored", async (t) => {
  const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [
    () => new TypeError("Failed to fetch"),
    ok,
  ]);
  store.save({ note: "one" });
  await pass();
  assert.deepEqual(statuses, ["saved", "saving", "error"]);

  // The lost save may have arrived, so even the same state is sent again.
  store.save({ note: "one" });
  await pass();
  const [lost, next] = sent();
  assert.deepEqual(next.state, { note: "one" });
  assert.deepEqual(next.replaces, LOADED);
  assert.ok((next.revision?.save ?? 0) > (lost.revision?.save ?? 0));
  assert.equal(statuses.at(-1), "saved");
});

test("once a newer state is stored elsewhere, the page says so and saves nothing more", async (t) => {
  const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [outdated]);
  store.save({ note: "changed" });
  await pass();
  assert.deepEqual(statuses, ["saved", "saving", "outdated"]);
  store.save({ note: "changed again" });
  await pass();
  assert.equal(sent().length, 1);
  assert.equal(statuses.at(-1), "outdated");
});

test("a reset sends no save that is still waiting, and lets one on its way arrive first", async (t) => {
  const first = awaited();
  const { pass, sent, store } = await openStore(t, loadedNote("stored"), [first.answer, cleared]);
  store.save({ note: "on its way" });
  await pass();
  store.save({ note: "still waiting" });
  const reset = store.reset();
  await pass();
  assert.equal(sent().length, 1);

  first.give(ok());
  assert.equal(await reset, true);
  const [save, deletion] = sent();
  assert.equal(sent().length, 2);
  assert.deepEqual(deletion.replaces, save.revision);
  assert.deepEqual(deletion.revision, save.revision);
  assert.deepEqual([save.owner, deletion.owner], [OWNER, OWNER]);
  // The page reloads now, and until then it saves nothing.
  store.save({ note: "after the reset" });
  await pass();
  assert.equal(sent().length, 2);
});

test("a reset that fails says so, and the change that was waiting is saved after all", async (t) => {
  const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [unavailable, ok]);
  store.save({ note: "still waiting" });
  assert.equal(await store.reset(), false);
  assert.equal(statuses.at(-1), "error");
  await pass();
  assert.deepEqual(sent()[1].state, { note: "still waiting" });
  assert.equal(statuses.at(-1), "saved");
});

test("a reset is refused when a newer state is stored elsewhere, and the page says so", async (t) => {
  const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [outdated]);
  assert.equal(await store.reset(), false);
  assert.deepEqual(sent()[0].replaces, LOADED);
  assert.equal(statuses.at(-1), "outdated");
  store.save({ note: "changed" });
  await pass();
  assert.equal(sent().length, 1);
});

test("after a failed load nothing is saved, and a reset deletes whatever is stored", async (t) => {
  const { pass, sent, shown, statuses, store } = await openStore(t, unavailable, [unavailable, cleared]);
  assert.deepEqual(shown, []);
  assert.deepEqual(statuses, ["load-failed"]);
  store.save({ note: "changed" });
  await pass();
  assert.deepEqual(sent(), []);

  assert.equal(await store.reset(), false);
  assert.equal(statuses.at(-1), "load-failed");
  store.save({ note: "changed again" });
  await pass();
  assert.equal(await store.reset(), true);
  assert.deepEqual(sent(), [{}, {}], "neither reset says what it replaces, because the page does not know");
});

test("no request waits forever: a reset waits for the save before it, and the planner for its load", async (t) => {
  const { pass, signals, store } = await openStore(t, loadedNote("stored"), [ok, unavailable]);
  store.save({ note: "changed" });
  await pass();
  await store.reset();
  assert.equal(signals().length, 3);
  assert.ok(signals().every((signal) => signal !== null));
});

test("a state that the planner cannot show counts as one that did not load", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stub = stubFetch(async () => loadedNote("stored")());
  t.after(() => stub.restore());
  const statuses: PersistenceStatus[] = [];
  const store = plannerStore<Note>({
    initial: { note: "opening" },
    onStatus: (status) => statuses.push(status),
    scope: "weekly",
  });
  await store.load(() => { throw new Error("cannot be shown"); });
  store.save({ note: "changed" });
  t.mock.timers.tick(350);
  await settle();
  assert.deepEqual(statuses, ["load-failed"]);
  assert.equal(stub.calls.length, 1);
});

test("a change is saved at once when the student leaves, in a request that outlives the page", async (t) => {
  const { outlivesPage, pass, sent, store } = await openStore(t, loadedNote("stored"), [ok, ok]);
  store.leave();
  await settle();
  assert.deepEqual(sent(), [], "the planner has not said yet what it shows of the stored state");

  store.save({ note: "changed" });
  store.leave();
  await settle();
  assert.deepEqual(sent().map(({ owner, state }) => [owner, state]), [[OWNER, { note: "changed" }]]);
  // It is stored now, so neither the end of the delay nor another way out sends it again.
  await pass();
  store.leave();
  await settle();
  assert.equal(sent().length, 1);

  store.save({ note: "changed again" });
  await pass();
  assert.deepEqual(outlivesPage(), [true, false]);
});

test("a save on its way may not survive the page, so it is sent again when the student leaves", async (t) => {
  const first = awaited();
  const { outlivesPage, pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [first.answer, ok]);
  store.save({ note: "changed" });
  await pass();
  store.leave();
  await settle();
  assert.deepEqual(sent().map(({ state }) => state), [{ note: "changed" }, { note: "changed" }]);
  assert.deepEqual(outlivesPage(), [false, true]);
  first.give(outdated());
  await settle();
  assert.equal(statuses.at(-1), "saved");
});

test("a state that is too large to outlive the page is still sent when the student leaves", async (t) => {
  const { outlivesPage, sent, store } = await openStore(t, loadedNote("stored"), [ok, ok, ok]);
  // Browsers count bytes, and refuse more than 65,536 of them.
  for (const note of ["x".repeat(59_000), "x".repeat(65_000), "é".repeat(32_500)]) {
    store.save({ note });
    store.leave();
    await settle();
  }
  assert.deepEqual(outlivesPage(), [true, false, false]);
  assert.equal(sent().length, 3);
});

test("a planner that saves nothing sends nothing when the student leaves or comes back", async (t) => {
  await t.test("after a failed load", async (t) => {
    const { looks, sent, store } = await openStore(t, unavailable);
    store.save({ note: "changed" });
    store.leave();
    await store.comeBack();
    assert.deepEqual([sent().length, looks()], [0, 0]);
  });
  await t.test("once it is outdated", async (t) => {
    const { looks, pass, sent, store } = await openStore(t, loadedNote("stored"), [outdated]);
    store.save({ note: "changed" });
    await pass();
    store.leave();
    await store.comeBack();
    assert.deepEqual([sent().length, looks()], [1, 0]);
  });
  await t.test("while it is reset", async (t) => {
    const { looks, sent, store } = await openStore(t, loadedNote("stored"), [cleared]);
    store.save({ note: "changed" });
    const reset = store.reset();
    store.leave();
    await store.comeBack();
    assert.equal(await reset, true);
    assert.deepEqual([sent().length, looks()], [1, 0]);
  });
});

test("a student who comes back learns at once that something else is stored", async (t) => {
  const elsewhere: Record<string, () => Response> = {
    "another page has saved": loadedNote("newer", { revision: { page: "third-page", save: 1 } }),
    "the page that this one loaded has saved again": loadedNote("newer", { revision: { ...LOADED, save: 5 } }),
    "another page has reset the planner": loadedNote(null),
    "the browser belongs to someone else": loadedNote("stored", { owner: "mark-of-another" }),
  };
  for (const [what, found] of Object.entries(elsewhere)) {
    await t.test(what, async (t) => {
      const { pass, sent, shown, statuses, store } = await openStore(t, loadedNote("stored"), [found]);
      await store.comeBack();
      assert.deepEqual(statuses, ["saved", "outdated"]);
      store.save({ note: "changed" });
      await pass();
      assert.deepEqual(sent(), []);
      assert.equal(shown.length, 1, "what is on screen stays until the student asks for the newer one");
    });
  }
});

test("a student who comes back to a page that nothing has overtaken goes on as before", async (t) => {
  const { looks, pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [
    loadedNote("stored"),
    unavailable,
    ok,
    () => loadedNote("changed", { revision: sent()[0].revision })(),
  ]);
  await store.comeBack();
  // A look that fails says nothing either way.
  await store.comeBack();
  assert.deepEqual(statuses, ["saved"]);
  store.save({ note: "changed" });
  await pass();
  await store.comeBack();
  assert.deepEqual(statuses, ["saved", "saving", "saved"]);
  assert.deepEqual([sent().length, looks()], [1, 3]);
});

test("with nothing stored, a page that comes back goes on as long as nothing is", async (t) => {
  const { statuses, store } = await openStore(t, loadedNote(null), [loadedNote(null), loadedNote("first")]);
  await store.comeBack();
  assert.deepEqual(statuses, ["saved"]);
  await store.comeBack();
  assert.deepEqual(statuses, ["saved", "outdated"]);
});

test("a save that has failed is sent again when the student comes back", async (t) => {
  const { looks, pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [
    () => new TypeError("Failed to fetch"),
    ok,
  ]);
  store.save({ note: "changed" });
  await pass();
  assert.equal(statuses.at(-1), "error");
  await store.comeBack();
  await settle();
  assert.deepEqual(sent().map(({ state }) => state), [{ note: "changed" }, { note: "changed" }]);
  assert.equal(statuses.at(-1), "saved");
  assert.equal(looks(), 0);
});

test("a save that is still on its way is not sent again when the student comes back", async (t) => {
  const save = awaited();
  const { looks, pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [
    save.answer,
    () => loadedNote("changed", { revision: sent()[0].revision })(),
  ]);
  store.save({ note: "changed" });
  await pass();
  const back = store.comeBack();
  await settle();
  save.give(ok());
  await back;
  assert.deepEqual([sent().length, looks()], [1, 1]);
  assert.equal(statuses.at(-1), "saved");
});

test("a look and a save at the same time do not mislead each other", async (t) => {
  for (const [when, found] of [
    ["before the save", () => loadedNote("stored")],
    ["after it", (own?: Revision) => loadedNote("changed", { revision: own })],
  ] as const) {
    await t.test(`the look can find what was stored ${when}`, async (t) => {
      const look = awaited();
      const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [look.answer, ok]);
      const back = store.comeBack();
      await settle();
      store.save({ note: "changed" });
      await pass();
      look.give(found(sent()[0].revision)());
      await back;
      assert.equal(statuses.at(-1), "saved");
    });
  }
  await t.test("a page that is outdated stays so, also when its last save got through before", async (t) => {
    const look = awaited();
    const save = awaited();
    const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [look.answer, save.answer]);
    const back = store.comeBack();
    await settle();
    store.save({ note: "changed" });
    await pass();
    look.give(loadedNote("newer", { revision: { page: "third-page", save: 1 } })());
    await back;
    save.give(ok());
    await settle();
    assert.equal(statuses.at(-1), "outdated");
    store.save({ note: "changed again" });
    await pass();
    assert.equal(sent().length, 1);
  });
  await t.test("a look that finds nothing after a reset is no news", async (t) => {
    const look = awaited();
    const { statuses, store } = await openStore(t, loadedNote("stored"), [look.answer, cleared]);
    const back = store.comeBack();
    await settle();
    assert.equal(await store.reset(), true);
    look.give(loadedNote(null)());
    await back;
    assert.equal(statuses.at(-1), "saving", "the page loads again now");
  });
});

test("a planner that opens again waits for the save it was left with", async (t) => {
  const save = awaited();
  const { sent, store } = await openStore(t, loadedNote("stored"), [
    save.answer,
    () => loadedNote("changed", { revision: sent()[0].revision })(),
  ]);
  store.save({ note: "changed" });
  store.leave();
  await settle();

  const shown: Array<Note | null> = [];
  const next = plannerStore<Note>({ initial: { note: "opening" }, onStatus: () => {}, scope: "weekly" });
  const opened = next.load((state) => shown.push(state));
  await settle();
  assert.deepEqual(shown, []);
  save.give(ok());
  await opened;
  assert.deepEqual(shown, [{ note: "changed" }]);
});
