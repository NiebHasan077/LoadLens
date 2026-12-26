import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";

export type AiPlanResponse = {
  plan: Plan;
  /** How many answers of the model it took until one passed every check. */
  generationAttempts: number;
};

export type AiPlanRequestBody = {
  /** What is left to plan of the week. */
  input: SchedulingInput;
  /** The blocks that stay, since they have started. */
  started: ScheduledTaskBlock[];
  /** What the student's local plan does with the rest. The AI plan is held against it. */
  localPlan: Pick<Plan, "blocks" | "unscheduled">;
  /** 0 for a first plan, then the number of the other one that the student asks for. */
  alternativeRequest: number;
  /** The plan that another one must differ from. */
  previousPlanBlocks: ScheduledTaskBlock[];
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
 * Wraps the call to the schedule route so that the same request is sent to the
 * model once. One that failed or was ended is forgotten, so asking again tries
 * again.
 */
export function createAiPlanRequester(fetchPlan: AiPlanFetcher) {
  const requests = new Map<string, Promise<AiPlanResponse>>();

  return function requestAiPlan(body: AiPlanRequestBody, signal: AbortSignal): Promise<AiPlanResponse> {
    const cacheKey = JSON.stringify(body);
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
