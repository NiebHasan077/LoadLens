import { loadLensSettings } from "@/db/runtime-env";
import type { Opening } from "@/lib/loadlens/opening";
import { accountState } from "@/lib/server/account";
import { aiReceivers } from "@/lib/server/ai-provider";

/**
 * Tells a page that opens what only the server knows. The planner on screen
 * loads at the same time, and only that request makes a new browser an owner.
 * Both together would make it two.
 */
export async function GET(request: Request) {
  const opening: Opening = {
    account: await accountState(request),
    aiReceivers: aiReceivers(loadLensSettings()),
  };
  return Response.json(opening, { headers: { "Cache-Control": "no-store" } });
}
