import {
  AiPlanRequestError,
  createAiPlanRequester,
  type AiPlanResponse,
} from "@/lib/loadlens/ai-plan-request";
import { askAi } from "../ask-ai";

/** Asks the server for an AI plan of the week. */
export const requestAiPlanForWeek = createAiPlanRequester(async (body) => {
  const response = await askAi("schedule", body);
  const result = await response.json() as AiPlanResponse & { message?: string; code?: string };
  if (!response.ok) {
    throw new AiPlanRequestError(
      result.message ?? "Claude could not prepare a schedule.",
      result.code ?? null,
    );
  }
  return result;
});
