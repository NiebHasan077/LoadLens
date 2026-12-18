import { DatabaseSync } from "node:sqlite";

// A stand-in for the Cloudflare D1 binding, backed by an in-memory SQLite
// database, so storage code runs its real SQL in tests. It covers the part of
// the D1 API that LoadLens uses: prepare, bind, run, first and all.

type Value = string | number | null;

function statement(database: DatabaseSync, sql: string, values: Value[]) {
  return {
    bind: (...bound: Value[]) => statement(database, sql, bound),
    async run() {
      const result = database.prepare(sql).run(...values);
      return { success: true, meta: { changes: Number(result.changes) } };
    },
    async first<T>() {
      return (database.prepare(sql).get(...values) ?? null) as T | null;
    },
    async all<T>() {
      return { success: true, results: database.prepare(sql).all(...values) as T[] };
    },
  };
}

/** An empty database with the D1 surface, plus `sqlite` for direct checks. */
export function createFakeD1() {
  const sqlite = new DatabaseSync(":memory:");
  const statements: string[] = [];
  return {
    sqlite,
    /** Every SQL text that was prepared, in order. */
    statements,
    prepare(sql: string) {
      statements.push(sql);
      return statement(sqlite, sql, []);
    },
  };
}
