import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// T3: the app reaches D1 one way, with prepared statements written in SQL.
// Drizzle stays only as the tool that writes migrations from db/schema.ts.
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("no runtime code uses the Drizzle client; only the schema file imports Drizzle", () => {
  assert.equal(existsSync("db/index.ts"), false);
  const importers = ["app", "lib", "db", "worker"]
    .flatMap(sourceFiles)
    .filter((file) => /from "drizzle-orm/.test(readFileSync(file, "utf8")));
  assert.deepEqual(importers, [join("db", "schema.ts")]);
});
