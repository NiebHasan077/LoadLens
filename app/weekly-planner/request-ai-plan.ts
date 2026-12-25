import {
  AiPlanRequestError,
  createAiPlanRequester,
  type AiPlanResponse,
} from "@/lib/loadlens/ai-plan-request";
import { askAi } from "../ask-ai";

/** Asks the server for an AI plan of the week. */
export const requestAiPlanForWeek = createAiPlanRequester(async (body, signal) => {
  const answer = await askAi("schedule", body, signal);
  const result = answer.body as AiPlanResponse & { message?: string; code?: string };
  if (!answer.ok) {
    throw new AiPlanRequestError(
      result.message ?? "Claude could not prepare a schedule.",
      result.code ?? null,
    );
  }
  return result;
});
