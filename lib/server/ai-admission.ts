import { spendDailyAiRequest } from "./ai-allowance.ts";
import { limitAiRequestRate } from "./ai-rate-limit.ts";
import { aiProviderConfigured } from "./structured-provider.ts";

/**
 * The check every AI route makes just before its first model call, after its
 * input checks. Returns null when the model call may go ahead, or the refusal
 * to send instead.
 *
 * The rate limit per address comes first, so a refused burst does not use up
 * the browser's daily allowance. Without a configured provider nothing is
 * counted: the model call then answers "not configured" and costs nothing.
 */
export async function admitAiRequest(request: Request, ownerId: string): Promise<Response | null> {
  if (!aiProviderConfigured()) return null;
  return (await limitAiRequestRate(request)) ?? (await spendDailyAiRequest(ownerId));
}
