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
//
// The whole app also has a daily budget (H17), because a script can drop its
// cookie and get a new allowance with every request. Only a total per day
// caps what the provider key can spend.

export const AI_DAILY_REQUESTS_DEFAULT = 30;
export const AI_DAILY_REQUESTS_TOTAL_DEFAULT = 50;

const DAILY_LIMIT_MESSAGE =
  "Today's AI allowance for this browser is used up. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";
const APP_DAILY_LIMIT_MESSAGE =
  "LoadLens has used today's AI requests for everyone. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";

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

const CREATE_BUDGET_TABLE = `
  CREATE TABLE IF NOT EXISTS ai_budget (
    day TEXT PRIMARY KEY NOT NULL,
    requests INTEGER NOT NULL
  )
`;

// Counts the request only while the app is under its daily limit. It returns
// no row when the request is refused.
const SPEND_ONE_APP_REQUEST = `
  INSERT INTO ai_budget (day, requests) VALUES (?, 1)
  ON CONFLICT(day) DO UPDATE SET requests = requests + 1
    WHERE requests < ?
  RETURNING requests
`;

/** AI_DAILY_REQUESTS_PER_OWNER as a whole number of at least 1, or the default. */
export function dailyAiRequestLimit(env: LimitEnvironment): number {
  return positiveWholeNumber(env.AI_DAILY_REQUESTS_PER_OWNER, AI_DAILY_REQUESTS_DEFAULT);
}

/** AI_DAILY_REQUESTS_TOTAL as a whole number of at least 1, or the default. */
export function appDailyAiRequestLimit(env: LimitEnvironment): number {
  return positiveWholeNumber(env.AI_DAILY_REQUESTS_TOTAL, AI_DAILY_REQUESTS_TOTAL_DEFAULT);
}

function nextUtcMidnight(now: Date) {
  const next = new Date(now.getTime());
  next.setUTCHours(24, 0, 0, 0);
  return next;
}

/** The refusal once a daily count is used up: AI comes back at midnight UTC. */
function untilMidnight(now: Date, status: number, code: string, message: string) {
  const resetAt = nextUtcMidnight(now);
  return limitRefusal(
    status,
    { code, message, retryable: false, resetAt: resetAt.toISOString() },
    { "retry-after": String(Math.ceil((resetAt.getTime() - now.getTime()) / 1000)) },
  );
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
  return untilMidnight(now, 429, "daily_ai_limit", DAILY_LIMIT_MESSAGE);
}

/**
 * Counts one AI request against the whole app's budget for the UTC day.
 * Returns null when the request may go ahead, or the response to send
 * instead: 503 once today's budget is used (the app, not this browser, is
 * out of AI requests), or 503 when the budget cannot be checked.
 */
export async function spendAppDailyAiRequest(options: LimitOptions = {}): Promise<Response | null> {
  const resolved = resolveLimitOptions(options);
  const { now } = resolved;
  const outcome = await countRequest(resolved, {
    name: "AI daily budget",
    createTable: CREATE_BUDGET_TABLE,
    count: SPEND_ONE_APP_REQUEST,
    values: [now.toISOString().slice(0, 10), appDailyAiRequestLimit(resolved.env)],
  });
  if (outcome === "counted") return null;
  if (outcome !== "refused") return outcome;
  return untilMidnight(now, 503, "app_daily_ai_limit", APP_DAILY_LIMIT_MESSAGE);
}
