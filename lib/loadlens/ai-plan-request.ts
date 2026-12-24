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

export const AI_PLAN_FAILED_MESSAGE =
  "The AI service could not complete this request. LoadLens is showing the validated local plan. Choose Plan with AI to try again.";

/** A refused AI plan request, with the code the schedule route answered. */
export class AiPlanRequestError extends Error {
  code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = "AiPlanRequestError";
    this.code = code;
  }
}

/** Refusals whose server message says when AI comes back, or what to do first. */
const EXPLAINED_CODES = new Set([
  "ai_consent_required",
  "daily_ai_limit",
  "rate_limited",
  "address_daily_ai_limit",
  "app_daily_ai_limit",
]);

/**
 * What the plan view says after an AI plan request fails. When an AI request
 * limit refused it, trying again at once would not help, so the server's own
 * message, which says when AI comes back, is shown instead of the usual one.
 */
export function aiPlanFailureMessage(error: unknown): string {
  return error instanceof AiPlanRequestError && error.code !== null && EXPLAINED_CODES.has(error.code)
    ? error.message
    : AI_PLAN_FAILED_MESSAGE;
}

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
