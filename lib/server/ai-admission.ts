import { loadLensSettings } from "../../db/runtime-env.ts";
import {
  spendAddressDailyAiRequest,
  spendAppDailyAiRequest,
  spendDailyAiRequest,
} from "./ai-allowance.ts";
import { consentRefusal } from "./ai-consent.ts";
import { aiProvidersFor, aiReceivers } from "./ai-provider.ts";
import { limitAiRequestRate } from "./ai-rate-limit.ts";
import type { AiRoute } from "./ai-route-settings.ts";

/**
 * The check every AI route makes just before its first model call, after its
 * input checks. Returns null when the model call may go ahead, or the refusal
 * to send instead.
 *
 * The student's consent comes first (ai-consent.ts), so a request that nobody
 * agreed to is not counted. The limits then run from the narrowest to the
 * widest, and each counts only the requests the ones before it let through:
 *
 * 1. The rate limit per address, so a refused burst does not use up the
 *    browser's daily allowance.
 * 2. The daily allowance per browser.
 * 3. The daily cap per address, after the allowance, so that a browser past
 *    its own allowance cannot use up the day for others on its network.
 * 4. The whole app's daily budget, last, so that requests refused for their
 *    address or browser cannot use it up for everyone.
 *
 * The trade-off: a request a later limit refuses has still used its place in
 * the earlier ones. A browser past its allowance that keeps asking can crowd
 * others on a shared network for that minute. A request refused for its
 * address's day still uses its browser's allowance, and one refused for the
 * app's budget still uses both, which all reset at the same midnight. None of
 * this costs a model call. While the settings give the route no provider, nobody
 * has to agree and nothing is counted: the model call then sends nothing, and the
 * route answers that the AI is off.
 */
export async function admitAiRequest(
  request: Request,
  ownerId: string,
  route: AiRoute,
): Promise<Response | null> {
  const settings = loadLensSettings();
  if (aiProvidersFor(route, settings).length === 0) return null;
  return (
    consentRefusal(request, aiReceivers(settings)) ??
    (await limitAiRequestRate(request)) ??
    (await spendDailyAiRequest(ownerId)) ??
    (await spendAddressDailyAiRequest(request)) ??
    (await spendAppDailyAiRequest())
  );
}
