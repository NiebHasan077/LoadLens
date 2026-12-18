import { getLoadLensRuntimeEnv } from "../../db/runtime-env.ts";

// Each owner (one browser, see owner.ts) may make a set number of AI requests
// per UTC day, shared by the Coach, task drafts and AI plans (H7). A request
// is counted just before its first model call, so a request rejected for bad
// input costs nothing, and once the day's allowance is used the routes refuse
// before any model call. The local planner never needs the allowance.
//
// The check fails closed: when the count cannot be read or written, the AI
// request is refused rather than let through uncounted.

export const AI_DAILY_REQUESTS_DEFAULT = 30;

const DAILY_LIMIT_MESSAGE =
  "Today's AI allowance for this browser is used up. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";
const UNAVAILABLE_MESSAGE =
  "LoadLens could not check today's AI allowance, so it did not call the AI service. Nothing was changed, and the local planner still works.";

type Environment = Readonly<Record<string, string | undefined>>;

/** The part of the D1 binding this file uses. */
type UsageStatement = {
  bind(...values: Array<string | number>): UsageStatement;
  run(): Promise<unknown>;
  first<T>(): Promise<T | null>;
};
type UsageDatabase = { prepare(sql: string): UsageStatement };

const CREATE_USAGE_TABLE = `
  CREATE TABLE IF NOT EXISTS ai_usage (
    owner_id TEXT NOT NULL,
    day TEXT NOT NULL,
    requests INTEGER NOT NULL,
    PRIMARY KEY (owner_id, day)
  )
`;

// One statement counts the request only while the owner is under the limit,
// so two requests at once cannot both take the last one. It returns no row
// when the request is refused.
const SPEND_ONE_REQUEST = `
  INSERT INTO ai_usage (owner_id, day, requests) VALUES (?, ?, 1)
  ON CONFLICT(owner_id, day) DO UPDATE SET requests = requests + 1
    WHERE requests < ?
  RETURNING requests
`;

/** AI_DAILY_REQUESTS_PER_OWNER as a whole number of at least 1, or the default. */
export function dailyAiRequestLimit(env: Environment): number {
  const raw = env.AI_DAILY_REQUESTS_PER_OWNER?.trim();
  return raw && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : AI_DAILY_REQUESTS_DEFAULT;
}

function nextUtcMidnight(now: Date) {
  const next = new Date(now.getTime());
  next.setUTCHours(24, 0, 0, 0);
  return next;
}

function refusal(status: number, body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return Response.json(
    { type: "error", ...body },
    { status, headers: { "cache-control": "no-store", ...headers } },
  );
}

/**
 * Counts one AI request for `ownerId`. Returns null when the request may go
 * ahead, or the response to send instead: 429 once today's allowance is used,
 * 503 when the allowance cannot be checked.
 */
export async function spendDailyAiRequest(
  ownerId: string,
  options: {
    d1?: UsageDatabase;
    env?: Environment;
    now?: Date;
    warn?: (message: string, details: Record<string, unknown>) => void;
  } = {},
): Promise<Response | null> {
  const d1 = "d1" in options ? options.d1 : getLoadLensRuntimeEnv()?.DB;
  const env = options.env ?? process.env;
  const now = options.now ?? new Date();
  const warn = options.warn ?? ((message, details) => console.warn(message, details));
  const unavailable = () =>
    refusal(503, { code: "ai_limit_unavailable", message: UNAVAILABLE_MESSAGE, retryable: true });

  if (!d1) {
    warn("AI allowance storage is unavailable", { reason: "no DB binding" });
    return unavailable();
  }
  let counted: { requests: number } | null;
  try {
    await d1.prepare(CREATE_USAGE_TABLE).run();
    counted = await d1
      .prepare(SPEND_ONE_REQUEST)
      .bind(ownerId, now.toISOString().slice(0, 10), dailyAiRequestLimit(env))
      .first<{ requests: number }>();
  } catch (error) {
    warn("AI allowance check failed", {
      errorType: error instanceof Error ? error.name : typeof error,
    });
    return unavailable();
  }
  if (counted) return null;

  const resetAt = nextUtcMidnight(now);
  return refusal(
    429,
    {
      code: "daily_ai_limit",
      message: DAILY_LIMIT_MESSAGE,
      retryable: false,
      resetAt: resetAt.toISOString(),
    },
    { "retry-after": String(Math.ceil((resetAt.getTime() - now.getTime()) / 1000)) },
  );
}
