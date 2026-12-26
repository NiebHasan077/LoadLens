import {
  countRequest,
  type LimitEnvironment,
  type LimitOptions,
  limitRefusal,
  positiveWholeNumber,
  resolveLimitOptions,
} from "./ai-limits.ts";
import { clientAddressKey } from "./ai-rate-limit.ts";

// Each owner (one browser, see owner.ts) may make a set number of AI requests
// per UTC day, shared by the Coach, task drafts and AI plans (H7). A request
// is counted just before its first model call, so a request rejected for bad
// input costs nothing, and once the day's allowance is used the routes refuse
// before any model call. The local planner never needs the allowance.
//
// The whole app also has a daily budget (H17), because a script can drop its
// cookie and get a new allowance with every request. Only a total per day
// caps what the provider key can spend.
//
// Each client address also has a daily cap under that budget (H19), so one
// place cannot use up the day's requests for everyone. The address is the one
// the rate limit counts by (ai-rate-limit.ts): IPv4, or an IPv6 /64 network.
// People behind one shared address, such as a campus network, share the cap.

export const AI_DAILY_REQUESTS_DEFAULT = 30;
export const AI_DAILY_REQUESTS_PER_ADDRESS_DEFAULT = 20;
export const AI_DAILY_REQUESTS_TOTAL_DEFAULT = 50;

const DAILY_LIMIT_MESSAGE =
  "Today's AI allowance for this browser is used up. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";
const ADDRESS_DAILY_LIMIT_MESSAGE =
  "Today's AI requests for this network are used up. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";
const APP_DAILY_LIMIT_MESSAGE =
  "LoadLens has used today's AI requests for everyone. Nothing was changed, the local planner still works, and AI requests are available again after midnight UTC.";

// Counts the request only while the owner is under the limit. It returns no
// row when the request is refused.
const SPEND_ONE_REQUEST = `
  INSERT INTO ai_usage (owner_id, day, requests) VALUES (?, ?, 1)
  ON CONFLICT(owner_id, day) DO UPDATE SET requests = requests + 1
    WHERE requests < ?
  RETURNING requests
`;

// The ai_address_day table holds one row per address, reused each day, so it
// keeps only each address's latest day, not a history of the days it used AI.
// A later day starts the count again. Within the same day the request is
// counted only while the address is under the cap, and no row comes back when
// it is refused. A day older than the stored one (clocks that disagree around
// midnight) counts toward the stored day instead of resetting it.
const SPEND_ONE_ADDRESS_REQUEST = `
  INSERT INTO ai_address_day (address, day, requests) VALUES (?, ?, 1)
  ON CONFLICT(address) DO UPDATE SET
    requests = CASE WHEN excluded.day > day THEN 1 ELSE requests + 1 END,
    day = MAX(day, excluded.day)
    WHERE excluded.day > day OR requests < ?
  RETURNING requests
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

/** AI_DAILY_REQUESTS_PER_ADDRESS as a whole number of at least 1, or the default. */
export function addressDailyAiRequestLimit(env: LimitEnvironment): number {
  return positiveWholeNumber(env.AI_DAILY_REQUESTS_PER_ADDRESS, AI_DAILY_REQUESTS_PER_ADDRESS_DEFAULT);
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
    count: SPEND_ONE_REQUEST,
    values: [ownerId, now.toISOString().slice(0, 10), dailyAiRequestLimit(resolved.env)],
  });
  if (outcome === "counted") return null;
  if (outcome !== "refused") return outcome;
  return untilMidnight(now, 429, "daily_ai_limit", DAILY_LIMIT_MESSAGE);
}

/**
 * Counts one AI request for the address `request` came from. Returns null
 * when the request may go ahead, or the response to send instead: 429 once
 * the address has used today's requests, 503 when the cap cannot be checked.
 * A request without a usable address counts under one shared key, as in the
 * rate limit, which already logs it.
 */
export async function spendAddressDailyAiRequest(
  request: Request,
  options: LimitOptions = {},
): Promise<Response | null> {
  const resolved = resolveLimitOptions(options);
  const { now } = resolved;
  const outcome = await countRequest(resolved, {
    name: "AI daily cap per address",
    count: SPEND_ONE_ADDRESS_REQUEST,
    values: [
      clientAddressKey(request),
      now.toISOString().slice(0, 10),
      addressDailyAiRequestLimit(resolved.env),
    ],
  });
  if (outcome === "counted") return null;
  if (outcome !== "refused") return outcome;
  return untilMidnight(now, 429, "address_daily_ai_limit", ADDRESS_DAILY_LIMIT_MESSAGE);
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
    count: SPEND_ONE_APP_REQUEST,
    values: [now.toISOString().slice(0, 10), appDailyAiRequestLimit(resolved.env)],
  });
  if (outcome === "counted") return null;
  if (outcome !== "refused") return outcome;
  return untilMidnight(now, 503, "app_daily_ai_limit", APP_DAILY_LIMIT_MESSAGE);
}
