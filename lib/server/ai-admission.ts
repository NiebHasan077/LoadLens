import { spendAppDailyAiRequest, spendDailyAiRequest } from "./ai-allowance.ts";
import { limitAiRequestRate } from "./ai-rate-limit.ts";
import { aiProviderConfigured } from "./structured-provider.ts";

/**
 * The check every AI route makes just before its first model call, after its
 * input checks. Returns null when the model call may go ahead, or the refusal
 * to send instead.
 *
 * The limits run from the narrowest to the widest, and each counts only the
 * requests the ones before it let through:
 *
 * 1. The rate limit per address, so a refused burst does not use up the
 *    browser's daily allowance.
 * 2. The daily allowance per browser.
 * 3. The whole app's daily budget, last, so that requests refused for their
 *    address or browser cannot use it up for everyone.
 *
 * The trade-off: a request a later limit refuses has still used its place in
 * the earlier ones. A browser past its allowance that keeps asking can crowd
 * others on a shared network for that minute, and once the app's budget is
 * used, requests still use their browsers' allowances, which reset at the
 * same midnight. None of this costs a model call. Without a configured
 * provider nothing is counted: the model call then answers "not configured"
 * and costs nothing.
 */
export async function admitAiRequest(request: Request, ownerId: string): Promise<Response | null> {
  if (!aiProviderConfigured()) return null;
  return (
    (await limitAiRequestRate(request)) ??
    (await spendDailyAiRequest(ownerId)) ??
    (await spendAppDailyAiRequest())
  );
}
