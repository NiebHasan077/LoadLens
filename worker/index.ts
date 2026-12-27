/**
 * Cloudflare Worker entry point of LoadLens. It answers what the page asks for.
 * The page itself and its files come from Cloudflare without it (wrangler.jsonc).
 */
import type { D1Database, ScheduledController } from "@cloudflare/workers-types";
import { setLoadLensRuntimeEnv } from "../db/runtime-env";
import { storageFailure } from "../db/storage-error";
import { CLEANUP_BATCH_SIZE, deleteUnusedRows } from "../db/unused-rows";
import { reportAiSettings } from "../lib/server/ai-settings-report";
import { withSecurityHeaders } from "../lib/server/security-headers";
import { answerApi, type Route } from "./api";

interface Env {
  DB: D1Database;
}

/** Every file that answers a request of the page, by its path from here. */
const ROUTES = import.meta.glob<Route>("../app/api/**/route.ts", { eager: true });

/** What the daily job deletes, in the words of the log. */
const CLEANUPS = [
  { name: "Planner cleanup", table: "planner_states", row: "saved plan", which: "that nobody had opened for a year" },
  { name: "Canvas cleanup", table: "canvas_links", row: "Canvas link", which: "that nobody had used for a year" },
  { name: "Account cleanup", table: "accounts", row: "account", which: "that nobody had used for a year" },
  { name: "Sign-in cleanup", table: "sign_ins", row: "sign-in", which: "that nobody had used for a year" },
  { name: "Allowance cleanup", table: "ai_usage", row: "browser count", which: "of earlier days" },
  { name: "Address cleanup", table: "ai_address_day", row: "address count", which: "of earlier days" },
  { name: "Rate cleanup", table: "ai_rate", row: "minute count", which: "of earlier days" },
  { name: "Budget cleanup", table: "ai_budget", row: "day count", which: "of earlier days" },
] as const;

const worker = {
  async fetch(request: Request, env: Env): Promise<Response> {
    setLoadLensRuntimeEnv(env);
    reportAiSettings();
    return withSecurityHeaders(await answerApi(request, ROUTES));
  },

  /**
   * The daily Cron Trigger in wrangler.jsonc: deletes the saved plans, Canvas
   * links and accounts that nobody has used for a year, and the counts of AI
   * requests of earlier days (db/unused-rows.ts). The log learns how many. A
   * failure is logged like a request's. It keeps the job from no other table, and
   * fails the run, which Cloudflare then shows as failed.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    setLoadLensRuntimeEnv(env);
    const errors: unknown[] = [];
    for (const { name, row, table, which } of CLEANUPS) {
      try {
        const deleted = await deleteUnusedRows(table, controller.scheduledTime);
        const rows = deleted === 1 ? `1 ${row}` : `${deleted} ${row}s`;
        const more = deleted >= CLEANUP_BATCH_SIZE ? " More remain for the next run." : "";
        console.log(`${name} deleted ${rows} ${which}.${more}`);
      } catch (error) {
        const failure = storageFailure(`${name} failed`, error);
        console.warn(failure.message, failure.details);
        errors.push(error);
      }
    }
    if (errors.length > 0) throw errors[0];
  },
};

export default worker;
