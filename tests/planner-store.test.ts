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
const ok = () => Response.json({ saved: true });
const outdated = () => Response.json({ message: "A newer version is saved." }, { status: 409 });
const unavailable = () => Response.json({ message: "Storage is down." }, { status: 500 });
const cleared = () => new Response(null, { status: 204 });
const loadedNote = (note: string | null, revision: Revision | null = LOADED) => () =>
  Response.json(note === null
    ? { state: null, schemaVersion: null, revision: null }
    : { state: { note }, schemaVersion: 1, revision });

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
  const loads = stub.calls.length;
  return {
    shown,
    statuses,
    store,
    async pass(ms = 350) {
      t.mock.timers.tick(ms);
      await settle();
    },
    signals: () => stub.calls.map(({ signal }) => signal),
    /** What each save or reset since the load sent. */
    sent: () => stub.calls.slice(loads).map(({ body }) => body as CapturedCall["body"] & {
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
  let answer: (response: Response) => void = () => undefined;
  const { pass, sent, statuses, store } = await openStore(t, loadedNote("stored"), [
    () => new Promise<Response>((resolve) => { answer = resolve; }),
    ok,
  ]);
  store.save({ note: "changed" });
  await pass();
  store.save({ note: "stored" });
  await pass();
  assert.deepEqual(sent().map(({ state }) => state), [{ note: "changed" }, { note: "stored" }]);
  // The answer to the first save arrives last, and changes nothing.
  answer(outdated());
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
  let answer: (response: Response) => void = () => undefined;
  const { pass, sent, store } = await openStore(t, loadedNote("stored"), [
    () => new Promise<Response>((resolve) => { answer = resolve; }),
    cleared,
  ]);
  store.save({ note: "on its way" });
  await pass();
  store.save({ note: "still waiting" });
  const reset = store.reset();
  await pass();
  assert.equal(sent().length, 1);

  answer(ok());
  assert.equal(await reset, true);
  const [save, deletion] = sent();
  assert.equal(sent().length, 2);
  assert.deepEqual(deletion.replaces, save.revision);
  assert.deepEqual(deletion.revision, save.revision);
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
