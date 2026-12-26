import { admitAiRequest } from "@/lib/server/ai-admission";
import { callClaudeStructured } from "@/lib/server/ai-gateway";
import { handleCoachRequest } from "@/lib/server/coach-handler";
import { browserOf, withOwnerCookies } from "@/lib/server/owner";
import { crossSiteRefusal } from "@/lib/server/request-guards";

export async function POST(request: Request) {
  const refused = crossSiteRefusal(request);
  if (refused) return refused;
  const browser = browserOf(request);
  const response = await handleCoachRequest(request, {
    callClaude: callClaudeStructured,
    env: process.env,
    admitAiRequest: () => admitAiRequest(request, browser.ownerId),
    warn: (message, details) => console.warn(message, details),
  });
  return withOwnerCookies(response, browser);
}
