/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import type { D1Database, ScheduledController } from "@cloudflare/workers-types";
import { setLoadLensRuntimeEnv } from "../db/runtime-env";
import { storageFailure } from "../db/storage-error";
import { CLEANUP_BATCH_SIZE, deleteUnusedRows } from "../db/unused-rows";
import { reportAiSettings } from "../lib/server/ai-settings-report";
import { runWithIncomingRequest } from "../lib/server/request-signal";

interface Env {
  ASSETS: { fetch(request: Request): Promise<Response> };
  DB: D1Database;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

// Image security config. SVG sources with .svg extension auto-skip the
// optimization endpoint on the client side (served directly, no proxy).
// To route SVGs through the optimizer (with security headers), set
// dangerouslyAllowSVG: true in next.config.js and uncomment below:
// const imageConfig: ImageConfig = { dangerouslyAllowSVG: true };

/** What the daily job deletes once nobody has used it for a year, in the words of the log. */
const CLEANUPS = [
  { name: "Planner cleanup", table: "planner_states", row: "saved plan", used: "opened" },
  { name: "Canvas cleanup", table: "canvas_links", row: "Canvas link", used: "used" },
  { name: "Account cleanup", table: "accounts", row: "account", used: "used" },
  { name: "Sign-in cleanup", table: "sign_ins", row: "sign-in", used: "used" },
] as const;

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    setLoadLensRuntimeEnv(env);
    reportAiSettings();
    const url = new URL(request.url);

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      return handleImageOptimization(request, {
        fetchAsset: (path) => env.ASSETS.fetch(new Request(new URL(path, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
    }

    // Routes read the cancel signal from this request, not from the copy
    // vinext passes them. See lib/server/request-signal.ts.
    return runWithIncomingRequest(request, () => handler.fetch(request, env, ctx));
  },

  /**
   * The daily Cron Trigger in wrangler.jsonc: deletes the saved plans, Canvas
   * links and accounts that nobody has used for a year (db/unused-rows.ts). The
   * log gets the counts only. A failure is logged like a request's. It keeps the
   * job from no other table, and fails the run, which Cloudflare then shows as
   * failed.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    setLoadLensRuntimeEnv(env);
    const errors: unknown[] = [];
    for (const { name, row, table, used } of CLEANUPS) {
      try {
        const deleted = await deleteUnusedRows(table, controller.scheduledTime);
        const rows = deleted === 1 ? `1 ${row}` : `${deleted} ${row}s`;
        const more = deleted >= CLEANUP_BATCH_SIZE ? " More remain for the next run." : "";
        console.log(`${name} deleted ${rows} that nobody had ${used} for a year.${more}`);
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
