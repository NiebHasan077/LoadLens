import assert from "node:assert/strict";
import test from "node:test";
import { createFakeD1 } from "./helpers/fake-d1.ts";

// T10 moved saved plans from one key column, "<owner>:<scope>", to separate
// owner_id and scope columns. These tests run the migrations on a database
// that holds rows in the old shape, as the next deploy will.

const FIRST_NEW_MIGRATION = "0005";
const OWNER = "0f4c2d9e-6a1b-4c3d-9e8f-7a6b5c4d3e2f";
const OTHER = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

type FakeD1 = ReturnType<typeof createFakeD1>;

type Row = {
  owner_id: string;
  scope: string;
  schema_version: number;
  payload: string;
  updated_at: string;
  opened_at: string;
};

function databaseWithOldRows(keys: string[]) {
  const database = createFakeD1({ migratedBefore: FIRST_NEW_MIGRATION });
  const insert = database.sqlite.prepare(
    "INSERT INTO planner_states (scope, schema_version, payload, updated_at) VALUES (?, 1, ?, '2026-03-01 10:00:00')",
  );
  for (const key of keys) insert.run(key, JSON.stringify({ key }));
  database.migrateFrom(FIRST_NEW_MIGRATION);
  return database;
}

function rows(database: FakeD1) {
  return database.sqlite
    .prepare("SELECT * FROM planner_states ORDER BY owner_id, scope")
    .all()
    .map((row) => ({ ...row }) as Row);
}

/** SQLite's own clock, in the format CURRENT_TIMESTAMP writes. */
function sqliteTime(database: FakeD1, modifier: string) {
  const row = database.sqlite.prepare("SELECT datetime('now', ?) AS time").get(modifier);
  return String(row?.time);
}

function tableShape(database: FakeD1) {
  const columns = database.sqlite
    .prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info('planner_states') ORDER BY cid")
    .all()
    .map((row) => ({ ...row }));
  const indexes = database.sqlite
    .prepare("SELECT name, \"unique\", origin FROM pragma_index_list('planner_states') ORDER BY name")
    .all()
    .map((row) => ({ ...row }));
  return { columns, indexes };
}

test("migration: each old row gets its owner and scope in separate columns, with its data unchanged", () => {
  const database = databaseWithOldRows([`${OWNER}:weekly`, `${OWNER}:courses`, `${OTHER}:weekly`]);
  const kept = rows(database).map(({ owner_id, scope, schema_version, payload, updated_at }) => ({
    owner_id,
    scope,
    schema_version,
    payload,
    updated_at,
  }));
  assert.deepEqual(kept, [
    { owner_id: OWNER, scope: "courses", schema_version: 1, payload: JSON.stringify({ key: `${OWNER}:courses` }), updated_at: "2026-03-01 10:00:00" },
    { owner_id: OWNER, scope: "weekly", schema_version: 1, payload: JSON.stringify({ key: `${OWNER}:weekly` }), updated_at: "2026-03-01 10:00:00" },
    { owner_id: OTHER, scope: "weekly", schema_version: 1, payload: JSON.stringify({ key: `${OTHER}:weekly` }), updated_at: "2026-03-01 10:00:00" },
  ]);
});

test("migration: an old row counts as opened when the migration ran, so the cleanup leaves it for a year", () => {
  const database = createFakeD1({ migratedBefore: FIRST_NEW_MIGRATION });
  database.sqlite
    .prepare("INSERT INTO planner_states (scope, schema_version, payload, updated_at) VALUES (?, 1, '{}', '2025-01-01 00:00:00')")
    .run(`${OWNER}:weekly`);
  const before = sqliteTime(database, "-1 minute");
  database.migrateFrom(FIRST_NEW_MIGRATION);
  const [row] = rows(database);
  assert.ok(row.opened_at >= before, `opened_at ${row.opened_at} is older than the migration`);
  assert.equal(row.updated_at, "2025-01-01 00:00:00");
});

test("migration: a key with no owner part stays, under no browser's owner id", () => {
  const database = databaseWithOldRows(["weekly", ":courses"]);
  assert.deepEqual(
    rows(database).map(({ owner_id, scope }) => ({ owner_id, scope })),
    [
      { owner_id: "", scope: ":courses" },
      { owner_id: "", scope: "weekly" },
    ],
  );
});

test("migration: the table keeps one row per owner and scope, and every row names its owner", () => {
  const database = databaseWithOldRows([`${OWNER}:weekly`]);
  assert.throws(
    () => database.sqlite
      .prepare("INSERT INTO planner_states (owner_id, scope, schema_version, payload) VALUES (?, 'weekly', 1, '{}')")
      .run(OWNER),
    /UNIQUE constraint failed/,
  );
  assert.throws(
    () => database.sqlite
      .prepare("INSERT INTO planner_states (scope, schema_version, payload) VALUES ('courses', 1, '{}')")
      .run(),
    /NOT NULL constraint failed: planner_states\.owner_id/,
  );
});

test("migration: an old database ends with the same table as a new one", () => {
  const migrated = tableShape(databaseWithOldRows([`${OWNER}:weekly`]));
  const fresh = tableShape(createFakeD1());
  assert.deepEqual(migrated, fresh);
  assert.deepEqual(
    fresh.columns.map(({ name, pk }) => ({ name, pk })),
    [
      { name: "owner_id", pk: 1 },
      { name: "scope", pk: 2 },
      { name: "schema_version", pk: 0 },
      { name: "payload", pk: 0 },
      { name: "updated_at", pk: 0 },
      { name: "opened_at", pk: 0 },
      { name: "saved_by", pk: 0 },
      { name: "save_number", pk: 0 },
    ],
  );
});
