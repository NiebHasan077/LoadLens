import type { D1Database } from "@cloudflare/workers-types";

type LoadLensRuntimeEnv = {
  DB?: D1Database;
};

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
 * The D1 database. Its tables come from the migrations in drizzle/, never from
 * the code that uses them. Without them each call fails with "no such table",
 * and the caller logs how to apply them (db/storage-error.ts).
 */
export function loadLensDatabase() {
  const d1 = getLoadLensRuntimeEnv()?.DB;
  if (!d1) throw new Error("LoadLens storage is unavailable.");
  return d1;
}
