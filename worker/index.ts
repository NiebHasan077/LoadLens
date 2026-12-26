/** Cloudflare Worker entry point for the vinext-starter template. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import type { D1Database, ScheduledController } from "@cloudflare/workers-types";
import { CLEANUP_BATCH_SIZE, deleteUnusedPlannerStates } from "../db/planner-state";
import { setLoadLensRuntimeEnv } from "../db/runtime-env";
import { storageFailure } from "../db/storage-error";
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

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    setLoadLensRuntimeEnv(env);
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
   * The daily Cron Trigger in wrangler.jsonc: deletes saved plans nobody has
   * opened for a year (db/planner-state.ts). The log gets the count only. A
   * failure is logged like a request's and fails the run, which Cloudflare
   * then shows as failed.
   */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    setLoadLensRuntimeEnv(env);
    let deleted: number;
    try {
      deleted = await deleteUnusedPlannerStates(controller.scheduledTime);
    } catch (error) {
      const failure = storageFailure("Planner cleanup failed", error);
      console.warn(failure.message, failure.details);
      throw error;
    }
    const plans = deleted === 1 ? "1 saved plan" : `${deleted} saved plans`;
    const more = deleted >= CLEANUP_BATCH_SIZE ? " More remain for the next run." : "";
    console.log(`Planner cleanup deleted ${plans} that nobody had opened for a year.${more}`);
  },
};

export default worker;
