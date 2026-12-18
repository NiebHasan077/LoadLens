import { spendDailyAiRequest } from "@/lib/server/ai-allowance";
import { aiProviderConfigured, callClaudeStructured } from "@/lib/server/ai-gateway";
import { handleCoachRequest } from "@/lib/server/coach-handler";
import { ownerFromRequest, withOwnerCookie } from "@/lib/server/owner";

export async function POST(request: Request) {
  const owner = ownerFromRequest(request);
  const response = await handleCoachRequest(request, {
    callClaude: callClaudeStructured,
    env: process.env,
    // Without a configured provider the model call answers "not configured",
    // so nothing is counted.
    spendAiRequest: async () =>
      aiProviderConfigured() ? spendDailyAiRequest(owner.ownerId) : null,
    warn: (message, details) => console.warn(message, details),
  });
  return withOwnerCookie(response, owner);
}
