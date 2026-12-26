import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { createFakeD1 } from "./helpers/fake-d1.ts";

// The migrations in drizzle/ build the database. drizzle-kit writes them from
// db/schema.ts and records the schema it wrote them for in drizzle/meta, the
// latest snapshot. A hand-written migration (`pnpm db:generate --custom`) is
// not checked by drizzle-kit, so this test compares the tables the migrations
// build with that snapshot.

type SnapshotColumn = { name: string; type: string; primaryKey: boolean; notNull: boolean; default?: string | number };
type SnapshotTable = {
  name: string;
  columns: Record<string, SnapshotColumn>;
  compositePrimaryKeys: Record<string, { columns: string[] }>;
  indexes: Record<string, unknown>;
};

const META = new URL("../drizzle/meta/", import.meta.url);

function latestSnapshot() {
  const [latest] = readdirSync(META)
    .filter((name) => name.endsWith("_snapshot.json"))
    .sort()
    .reverse();
  return JSON.parse(readFileSync(new URL(latest, META), "utf8")) as { tables: Record<string, SnapshotTable> };
}

/** What a column should look like in `PRAGMA table_info`, from the snapshot. */
function expectedColumns(table: SnapshotTable) {
  const composite = Object.values(table.compositePrimaryKeys)[0]?.columns ?? [];
  return Object.values(table.columns).map((column) => ({
    name: column.name,
    type: column.type.toLowerCase(),
    notnull: column.notNull ? 1 : 0,
    dflt_value: column.default === undefined ? null : String(column.default),
    pk: column.primaryKey ? 1 : composite.indexOf(column.name) + 1,
  }));
}

function builtColumns(database: ReturnType<typeof createFakeD1>, table: string) {
  return database.sqlite
    .prepare("SELECT name, type, \"notnull\", dflt_value, pk FROM pragma_table_info(?) ORDER BY cid")
    .all(table)
    .map((row) => ({ ...row, type: String(row.type).toLowerCase() }));
}

test("migrations: they build every table of the latest drizzle/meta snapshot, and no other", () => {
  const database = createFakeD1();
  const built = database.sqlite
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  assert.deepEqual(built, Object.keys(latestSnapshot().tables).sort());
});

test("migrations: each table has the columns, defaults and primary key of the latest drizzle/meta snapshot", () => {
  const database = createFakeD1();
  for (const table of Object.values(latestSnapshot().tables)) {
    assert.deepEqual(builtColumns(database, table.name), expectedColumns(table), table.name);
    assert.deepEqual(table.indexes, {}, `${table.name}: add index checks here once a table has one`);
  }
});
