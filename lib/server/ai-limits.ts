import { getLoadLensRuntimeEnv, loadLensSettings } from "../../db/runtime-env.ts";
import { storageFailure } from "../../db/storage-error.ts";

// What the request limits share: the daily allowance per browser, the daily
// cap per address and the whole app's daily budget for AI (ai-allowance.ts),
// and the rate limits per address (ai-rate-limit.ts). Each limit keeps its
// count in one D1 table and changes it with one statement, so two requests at
// once cannot both take the last place. The tables come from the migrations
// in drizzle/, never from this code.
//
// The limits fail closed: when a count cannot be read or written, the
// request is refused rather than let through uncounted.

export type LimitEnvironment = Readonly<Record<string, string | undefined>>;

/** The part of the D1 binding the limits use. */
export type LimitStatement = {
  bind(...values: Array<string | number>): LimitStatement;
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
};
export type LimitDatabase = { prepare(sql: string): LimitStatement };

type Warn = (message: string, details: Record<string, unknown>) => void;

/** Test seams. Left out, a limit uses the worker's database and settings, and the clock. */
export type LimitOptions = {
  d1?: LimitDatabase;
  env?: LimitEnvironment;
  now?: Date;
  warn?: Warn;
};

export type ResolvedLimitOptions = {
  d1: LimitDatabase | undefined;
  env: LimitEnvironment;
  now: Date;
  warn: Warn;
};

/** What the student reads when a count cannot be read or written. */
type Unavailable = { code: string; message: string };

const AI_UNAVAILABLE: Unavailable = {
  code: "ai_limit_unavailable",
  message: "LoadLens could not check its AI request limits, so it did not call the AI service. Nothing was changed, and the local planner still works.",
};

export function resolveLimitOptions(options: LimitOptions): ResolvedLimitOptions {
  return {
    d1: "d1" in options ? options.d1 : getLoadLensRuntimeEnv()?.DB,
    env: options.env ?? loadLensSettings(),
    now: options.now ?? new Date(),
    warn: options.warn ?? ((message, details) => console.warn(message, details)),
  };
}

/** The settings of these limits. One of them at 0 turns the AI off (ai-provider.ts). */
export const AI_LIMIT_SETTINGS = [
  "AI_DAILY_REQUESTS_PER_OWNER",
  "AI_DAILY_REQUESTS_PER_ADDRESS",
  "AI_DAILY_REQUESTS_TOTAL",
  "AI_REQUESTS_PER_MINUTE_PER_ADDRESS",
] as const;

export function isZero(value: string): boolean {
  return /^0+$/.test(value);
}

export function isWholeNumberAboveZero(value: string): boolean {
  return /^[1-9][0-9]*$/.test(value);
}

/** A positive whole number from `raw`, or `fallback`. */
export function positiveWholeNumber(raw: string | undefined, fallback: number): number {
  const value = raw?.trim();
  return value && isWholeNumberAboveZero(value) ? Number(value) : fallback;
}

/** The JSON error a limit answers with. It is never cached. */
export function limitRefusal(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return Response.json(
    { type: "error", ...body },
    { status, headers: { "cache-control": "no-store", ...headers } },
  );
}

/**
 * Runs the limit's counting statement, which returns a row when it counted
 * the request and none when it refused it. A missing database or a storage
 * error, such as a table the migrations never created, becomes the 503 to
 * send, which speaks of AI unless the limit is for something else.
 */
export async function countRequest(
  options: ResolvedLimitOptions,
  limit: { name: string; count: string; values: Array<string | number>; unavailable?: Unavailable },
): Promise<"counted" | "refused" | Response> {
  const unavailable = () =>
    limitRefusal(503, { ...(limit.unavailable ?? AI_UNAVAILABLE), retryable: true });
  if (!options.d1) {
    options.warn(`${limit.name} storage is unavailable`, { reason: "no DB binding" });
    return unavailable();
  }
  try {
    const row = await options.d1
      .prepare(limit.count)
      .bind(...limit.values)
      .first<Record<string, unknown>>();
    return row ? "counted" : "refused";
  } catch (error) {
    const failure = storageFailure(`${limit.name} check failed`, error);
    options.warn(failure.message, failure.details);
    return unavailable();
  }
}
