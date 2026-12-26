import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

// A stand-in for the Cloudflare D1 binding, backed by an in-memory SQLite
// database, so storage code runs its real SQL in tests. It covers the part of
// the D1 API that LoadLens uses: prepare, bind, run, first, all and batch.
//
// Like a deployed database, it starts with the migrations in drizzle/
// applied, in file-name order, which is the order Wrangler applies them in.
// The app never creates tables itself.

type Value = string | number | null;

const MIGRATIONS = new URL("../../drizzle/", import.meta.url);
let migrationFiles: Array<{ name: string; sql: string }> | undefined;

function migrations() {
  migrationFiles ??= readdirSync(MIGRATIONS)
    .filter((name) => name.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(new URL(name, MIGRATIONS), "utf8") }));
  return migrationFiles;
}

function statement(database: DatabaseSync, sql: string, values: Value[]) {
  const execute = () => {
    const result = database.prepare(sql).run(...values);
    return { success: true, meta: { changes: Number(result.changes) } };
  };
  return {
    bind: (...bound: Value[]) => statement(database, sql, bound),
    /** For batch. D1 itself has no such method. */
    execute,
    async run() {
      return execute();
    },
    async first<T>() {
      return (database.prepare(sql).get(...values) ?? null) as T | null;
    },
    async all<T>() {
      return { success: true, results: database.prepare(sql).all(...values) as T[] };
    },
  };
}

/**
 * A migrated database with the D1 surface, plus `sqlite` for direct checks.
 * `{ migrated: false }` gives one with no tables, like a database that never
 * got the migrations. `{ migratedBefore: "0005" }` stops before the migration
 * whose file name starts so, like a database deployed with older code, and
 * `migrateFrom("0005")` then applies the rest, as the next deploy would.
 */
export function createFakeD1(options: { migrated?: boolean; migratedBefore?: string } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const apply = (wanted: (name: string) => boolean) => {
    for (const migration of migrations()) {
      if (wanted(migration.name)) sqlite.exec(migration.sql);
    }
  };
  if (options.migrated !== false) {
    const before = options.migratedBefore;
    apply((name) => before === undefined || name < before);
  }
  const statements: string[] = [];
  return {
    sqlite,
    /** Every SQL text the app prepared, in order. Migrations are not included. */
    statements,
    prepare(sql: string) {
      statements.push(sql);
      return statement(sqlite, sql, []);
    },
    /** Runs the statements in order, and undoes them all when one fails. */
    async batch(batched: Array<{ execute: () => unknown }>) {
      sqlite.exec("BEGIN");
      try {
        const results = batched.map((prepared) => prepared.execute());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    /** Applies the migrations from the one whose file name starts with `first`. */
    migrateFrom(first: string) {
      apply((name) => name >= first);
    },
  };
}

/**
 * A fake D1 whose load of a saved plan fails for the scopes in `failing`, as
 * a storage error would. Only the load's read fails (the one that also asks
 * whether the open mark is due), so saves and the read after a save work.
 * Deleting a saved plan fails for the scopes in `failingDeletes`.
 */
export function withFailingPlanReads(database = createFakeD1()) {
  const failing = new Set<string>();
  const failingDeletes = new Set<string>();
  const failFor = (scopes: Set<string>, values: Value[]) => {
    if (values.some((value) => typeof value === "string" && scopes.has(value))) {
      throw new Error("D1_ERROR: storage is busy");
    }
  };
  return {
    database,
    failing,
    failingDeletes,
    prepare(sql: string) {
      const prepared = database.prepare(sql);
      if (/\bAS mark_due\b/.test(sql)) {
        return {
          ...prepared,
          bind: (...values: Value[]) => {
            const bound = prepared.bind(...values);
            return {
              ...bound,
              async first<T>() {
                failFor(failing, values);
                return bound.first<T>();
              },
            };
          },
        };
      }
      if (/^\s*DELETE FROM planner_states WHERE owner_id = \?/.test(sql)) {
        return {
          ...prepared,
          bind: (...values: Value[]) => {
            const bound = prepared.bind(...values);
            return {
              ...bound,
              async run() {
                failFor(failingDeletes, values);
                return bound.run();
              },
            };
          },
        };
      }
      return prepared;
    },
  };
}

/** Keeps the server's warnings about failed loads out of the test output. */
export function quietServerWarnings() {
  const original = console.warn;
  console.warn = () => {};
  return () => {
    console.warn = original;
  };
}
