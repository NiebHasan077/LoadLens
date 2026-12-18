import type { ClaudeScheduleNarrative } from "./claude-schedule.ts";
import type { Plan, SchedulingInput } from "./types.ts";

export type AiPlanResponse = {
  plan: Plan;
  explanation: ClaudeScheduleNarrative;
  quality: { score: number; valid: true };
  promptIteration: number;
  alternativeRequest: number;
  generationAttempts: number;
};

export type AiPlanReferenceBlock = {
  taskId: string;
  startAt: string;
  endAt: string;
};

export type AiPlanRequestBody = {
  input: SchedulingInput;
  alternativeRequest: number;
  previousPlanBlocks: AiPlanReferenceBlock[];
};

export type AiPlanFetcher = (body: AiPlanRequestBody) => Promise<AiPlanResponse>;

/**
 * Wraps the call to the schedule route so that one week is sent to the model
 * once. A request is remembered by the week's input fingerprint, the number of
 * the alternative asked for and the plan that alternative must differ from. A
 * failed request is forgotten, so asking again tries again.
 */
export function createAiPlanRequester(fetchPlan: AiPlanFetcher) {
  const requests = new Map<string, Promise<AiPlanResponse>>();

  return function requestAiPlan(
    input: SchedulingInput,
    fingerprint: string,
    alternativeRequest = 0,
    previousPlanBlocks: AiPlanReferenceBlock[] = [],
  ): Promise<AiPlanResponse> {
    const previousSignature = previousPlanBlocks
      .map((block) => `${block.taskId}:${block.startAt}:${block.endAt}`)
      .join("|");
    const cacheKey = `${fingerprint}:${alternativeRequest}:${previousSignature}`;
    const cached = requests.get(cacheKey);
    if (cached) return cached;

    const request = fetchPlan({ input, alternativeRequest, previousPlanBlocks })
      .catch((error: unknown) => {
        requests.delete(cacheKey);
        throw error;
      });

    requests.set(cacheKey, request);
    return request;
  };
}
