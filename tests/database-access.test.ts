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

const DRIZZLE = /["']drizzle-orm(\/[^"']*)?["']/;
// A value import of the schema would bring Drizzle back through it; a type import is erased.
const SCHEMA_VALUE_IMPORT = /import\s+(?!type\b)[^;]*?["'][^"']*(db\/schema|\.\/schema)(\.ts)?["']|import\(\s*["'][^"']*schema/;

test("no runtime code uses the Drizzle client; only the schema file imports Drizzle", () => {
  assert.equal(existsSync("db/index.ts"), false);
  const files = ["app", "lib", "db", "worker"].flatMap(sourceFiles);
  const importers = files.filter((file) => DRIZZLE.test(readFileSync(file, "utf8")));
  assert.deepEqual(importers, [join("db", "schema.ts")]);
  const schemaImporters = files.filter((file) => SCHEMA_VALUE_IMPORT.test(readFileSync(file, "utf8")));
  assert.deepEqual(schemaImporters, []);
  for (const line of [
    'import { drizzle } from "drizzle-orm/d1";',
    "const { drizzle } = await import('drizzle-orm/d1');",
    'import "drizzle-orm";',
  ]) {
    assert.match(line, DRIZZLE, line);
  }
  assert.match('import * as schema from "./schema";', SCHEMA_VALUE_IMPORT);
  assert.doesNotMatch('import type { PlannerState } from "../db/schema.ts";', SCHEMA_VALUE_IMPORT);
});
