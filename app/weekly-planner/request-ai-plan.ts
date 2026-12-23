import {
  AiPlanRequestError,
  createAiPlanRequester,
  type AiPlanResponse,
} from "@/lib/loadlens/ai-plan-request";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";

/** Asks the server for an AI plan of the week. */
export const requestAiPlanForWeek = createAiPlanRequester(async (body) => {
  // The browser waits a little longer than the server's whole time budget
  // for this route, so it never gives up on a request the server still runs.
  const response = await fetchWithTimeout("/api/claude/plan-proposal", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }, browserWaitMs("schedule"));
  const result = await response.json() as AiPlanResponse & { message?: string; code?: string };
  if (!response.ok) {
    throw new AiPlanRequestError(
      result.message ?? "Claude could not prepare a schedule.",
      result.code ?? null,
    );
  }
  return result;
});
