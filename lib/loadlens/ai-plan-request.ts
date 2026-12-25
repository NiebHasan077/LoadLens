import type { Plan, SchedulingInput } from "./types.ts";

export type AiPlanResponse = {
  plan: Plan;
  /** How many answers of the model it took until one passed every check. */
  generationAttempts: number;
};

export type AiPlanReferenceBlock = {
  taskId: string;
  startAt: string;
  endAt: string;
};

export type AiPlanRequestBody = {
  input: SchedulingInput;
  /** 0 for a first plan, then the number of the other one that the student asks for. */
  alternativeRequest: number;
  /** The plan that another one must differ from. */
  previousPlanBlocks: AiPlanReferenceBlock[];
  /** What the student wrote about the plan they would like. */
  wishes: string;
};

export type AiPlanFetcher = (body: AiPlanRequestBody, signal: AbortSignal) => Promise<AiPlanResponse>;

export const AI_PLAN_FAILED_MESSAGE =
  "The AI could not make a plan this time, and nothing on your calendar has changed. You can try again.";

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
 * once. A request is remembered by the week's input fingerprint and all else
 * that it asks for. One that failed or was ended is forgotten, so asking again
 * tries again.
 */
export function createAiPlanRequester(fetchPlan: AiPlanFetcher) {
  const requests = new Map<string, Promise<AiPlanResponse>>();

  return function requestAiPlan(
    body: AiPlanRequestBody,
    fingerprint: string,
    signal: AbortSignal,
  ): Promise<AiPlanResponse> {
    const { alternativeRequest, previousPlanBlocks, wishes } = body;
    const cacheKey = JSON.stringify([fingerprint, alternativeRequest, previousPlanBlocks, wishes]);
    const cached = requests.get(cacheKey);
    if (cached) return cached;

    const request = fetchPlan(body, signal)
      .catch((error: unknown) => {
        requests.delete(cacheKey);
        throw error;
      });

    requests.set(cacheKey, request);
    return request;
  };
}
