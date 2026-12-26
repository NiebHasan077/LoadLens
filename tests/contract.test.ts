import assert from "node:assert/strict";
import test from "node:test";
import {
  anyOf,
  arrayOf,
  boolean,
  ContractError,
  integer,
  nullable,
  object,
  oneOf,
  string,
} from "../lib/loadlens/contract.ts";

const sample = object({
  name: string("Name"),
  count: integer(),
  done: boolean(),
  size: nullable(oneOf(["small", "large"])),
  note: nullable(string(), "Optional note"),
  tags: arrayOf(oneOf(["a", "b"]), "Tags"),
  inner: object({ title: string() }),
});

function validSample() {
  return {
    name: "Groceries",
    count: 2,
    done: false,
    size: null,
    note: "Bring bags",
    tags: ["a"],
    inner: { title: "Shop" },
  } as Record<string, unknown>;
}

test("a contract yields the output format that structured outputs accept", () => {
  assert.deepEqual(sample.schema, {
    type: "object",
    additionalProperties: false,
    properties: {
      name: { type: "string", description: "Name" },
      count: { type: "integer" },
      done: { type: "boolean" },
      size: { anyOf: [{ type: "string", enum: ["small", "large"] }, { type: "null" }] },
      note: { type: ["string", "null"], description: "Optional note" },
      tags: { type: "array", items: { type: "string", enum: ["a", "b"] }, description: "Tags" },
      inner: {
        type: "object",
        additionalProperties: false,
        properties: { title: { type: "string" } },
        required: ["title"],
      },
    },
    required: ["name", "count", "done", "size", "note", "tags", "inner"],
  });
  assert.deepEqual(sample.keys, ["name", "count", "done", "size", "note", "tags", "inner"]);
});

test("the same contract checks an answer and returns a copy of it", () => {
  const value = validSample();
  const checked = sample.check(value);
  assert.deepEqual(checked, value);
  assert.notEqual(checked, value);
  assert.equal(sample.check({ ...value, size: "large", note: null }).size, "large");
});

test("a failed check names the path of the problem and never the value", () => {
  const cases: Array<[unknown, RegExp]> = [
    ["Groceries", /^output must be an object$/],
    [null, /^output must be an object$/],
    [[validSample()], /^output must be an object$/],
    [{ ...validSample(), extra: "Weekly groceries" }, /^extra is not part of the contract$/],
    [JSON.parse('{"__proto__": 1}'), /^__proto__ is not part of the contract$/],
    [{ ...validSample(), toString: "x" }, /^toString is not part of the contract$/],
    [{ ...validSample(), "Weekly groceries\nand more": 1 }, /^output has a property that is not part of the contract$/],
    [{ ...validSample(), inner: { title: "Shop", ["x".repeat(42)]: 1 } }, /^inner has a property that is not part of the contract$/],
    [{ ...validSample(), name: { secret: "Weekly groceries" } }, /^name must be a string$/],
    [{ ...validSample(), count: 1.5 }, /^count must be an integer$/],
    [{ ...validSample(), count: "2" }, /^count must be an integer$/],
    [{ ...validSample(), done: "Weekly groceries" }, /^done must be true or false$/],
    [{ ...validSample(), size: "medium" }, /^size must be one of: small, large$/],
    [{ ...validSample(), note: 7 }, /^note must be a string$/],
    [{ ...validSample(), tags: "a" }, /^tags must be a list$/],
    [{ ...validSample(), tags: ["a", "c"] }, /^tags\[1\] must be one of: a, b$/],
    [{ ...validSample(), inner: { title: 3 } }, /^inner\.title must be a string$/],
    [{ ...validSample(), inner: {} }, /^inner\.title is missing$/],
  ];
  for (const [value, message] of cases) {
    assert.throws(
      () => sample.check(value),
      (error: unknown) =>
        error instanceof ContractError &&
        message.test(error.message) &&
        !error.message.includes("groceries"),
      `expected ${message}`,
    );
  }

  const missing = validSample();
  delete missing.count;
  assert.throws(
    () => sample.check(missing),
    (error: unknown) => error instanceof ContractError && error.message === "count is missing",
  );
});

test("anyOf takes the first option that accepts the value", () => {
  const value = anyOf([string(), integer(), arrayOf(integer())], "Any value");
  assert.deepEqual(value.schema, {
    anyOf: [{ type: "string" }, { type: "integer" }, { type: "array", items: { type: "integer" } }],
    description: "Any value",
  });
  assert.equal(value.check("Shop"), "Shop");
  assert.equal(value.check(3), 3);
  assert.deepEqual(value.check([1, 2]), [1, 2]);
  for (const wrong of [null, true, 1.5, ["a"], { secret: "Weekly groceries" }]) {
    assert.throws(
      () => value.check(wrong, "changes[0].value"),
      (error: unknown) =>
        error instanceof ContractError &&
        error.message === "changes[0].value does not match any allowed type",
    );
  }
  assert.equal(sample.fields.count.check(4), 4);
});
