import {
  countRequest,
  type LimitEnvironment,
  type LimitOptions,
  limitRefusal,
  positiveWholeNumber,
  resolveLimitOptions,
} from "./ai-limits.ts";

// Each owner (one browser, see owner.ts) may make a set number of AI requests
// per UTC day, shared by the Coach, task drafts and AI plans (H7). A request
// is counted just before its first model call, so a request rejected for bad
// input costs nothing, and once the day's allowance is used the routes refuse
// before any model call. The local planner never needs the allowance.

export const AI_DAILY_REQUESTS_DEFAULT = 30;

const DAILY_LIMIT_MESSAGE =
  "Today's AI allowance for this browser is used up. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";

const CREATE_USAGE_TABLE = `
  CREATE TABLE IF NOT EXISTS ai_usage (
    owner_id TEXT NOT NULL,
    day TEXT NOT NULL,
    requests INTEGER NOT NULL,
    PRIMARY KEY (owner_id, day)
  )
`;

// Counts the request only while the owner is under the limit. It returns no
// row when the request is refused.
const SPEND_ONE_REQUEST = `
  INSERT INTO ai_usage (owner_id, day, requests) VALUES (?, ?, 1)
  ON CONFLICT(owner_id, day) DO UPDATE SET requests = requests + 1
    WHERE requests < ?
  RETURNING requests
`;

/** AI_DAILY_REQUESTS_PER_OWNER as a whole number of at least 1, or the default. */
export function dailyAiRequestLimit(env: LimitEnvironment): number {
  return positiveWholeNumber(env.AI_DAILY_REQUESTS_PER_OWNER, AI_DAILY_REQUESTS_DEFAULT);
}

function nextUtcMidnight(now: Date) {
  const next = new Date(now.getTime());
  next.setUTCHours(24, 0, 0, 0);
  return next;
}

/**
 * Counts one AI request for `ownerId`. Returns null when the request may go
 * ahead, or the response to send instead: 429 once today's allowance is used,
 * 503 when the allowance cannot be checked.
 */
export async function spendDailyAiRequest(
  ownerId: string,
  options: LimitOptions = {},
): Promise<Response | null> {
  const resolved = resolveLimitOptions(options);
  const { now } = resolved;
  const outcome = await countRequest(resolved, {
    name: "AI allowance",
    createTable: CREATE_USAGE_TABLE,
    count: SPEND_ONE_REQUEST,
    values: [ownerId, now.toISOString().slice(0, 10), dailyAiRequestLimit(resolved.env)],
  });
  if (outcome === "counted") return null;
  if (outcome !== "refused") return outcome;

  const resetAt = nextUtcMidnight(now);
  return limitRefusal(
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
