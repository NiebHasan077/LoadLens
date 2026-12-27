import type { D1Database } from "@cloudflare/workers-types";

type LoadLensRuntimeEnv = {
  DB?: D1Database;
};

/** The settings and the secrets of the server, by their names in .env.example. */
export type LoadLensSettings = Readonly<Record<string, string | undefined>>;

declare global {
  var __loadlensRuntimeEnv: LoadLensRuntimeEnv | undefined;
}

export function setLoadLensRuntimeEnv(env: LoadLensRuntimeEnv) {
  globalThis.__loadlensRuntimeEnv = env;
}

export function getLoadLensRuntimeEnv() {
  return globalThis.__loadlensRuntimeEnv;
}

/**
 * The settings come to the worker with each request, beside the database. Node's
 * `process.env` holds them there too, but a fresh worker needs more computing time to
 * set up `process` than for the rest of its first answer (W8). So only what runs
 * without a worker reads them there: a script, or a unit test.
 */
export function loadLensSettings(): LoadLensSettings {
  const settings: Record<string, string> = {};
  for (const [name, value] of Object.entries(getLoadLensRuntimeEnv() ?? process.env)) {
    // Cloudflare's dashboard can store a limit as the number that it is.
    if (["string", "number", "boolean"].includes(typeof value)) settings[name] = String(value);
  }
  return settings;
}

/**
 * The D1 database. Its tables come from the migrations in drizzle/, never from
 * the code that uses them. Without them each call fails with "no such table",
 * and the caller logs how to apply them (db/storage-error.ts).
 */
export function loadLensDatabase() {
  const d1 = getLoadLensRuntimeEnv()?.DB;
  if (!d1) throw new Error("LoadLens storage is unavailable.");
  return d1;
}
