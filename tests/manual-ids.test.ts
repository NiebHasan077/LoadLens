import assert from "node:assert/strict";
import test from "node:test";
import { newManualEventIds, newManualTaskId } from "../lib/loadlens/manual-ids.ts";

test("a task the student adds is named by the time it was added", () => {
  assert.equal(newManualTaskId([], 1_765_000_000_000), "manual-1765000000000");
});

test("a new task never takes the id of a task already in the week", () => {
  const taken = ["manual-1000", "manual-1001", "groceries"];
  assert.equal(newManualTaskId(taken, 1000), "manual-1002");
  assert.equal(newManualTaskId(taken, 999), "manual-999");
});

test("the id does not depend on how many tasks the week holds", () => {
  // Counting tasks gave a task added after a delete the id of an earlier one.
  const afterAddingOne = ["a", "b", newManualTaskId(["a", "b"], 5000)];
  const afterADelete = afterAddingOne.slice(1);
  const next = newManualTaskId(afterADelete, 6000);
  assert.ok(!afterADelete.includes(next));
  assert.notEqual(next, afterAddingOne[2]);
});

test("events added together get one id each, none of them taken", () => {
  assert.deepEqual(newManualEventIds(3, ["event-1001"], 1000), ["event-1000", "event-1002", "event-1003"]);
});
