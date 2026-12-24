import { PlanRejection } from "../loadlens/claude-schedule.ts";
import { ClaudeCancelledError } from "./ai-errors.ts";
import { logAiPlan, type AiPlanRecord } from "./ai-usage-log.ts";

// The attempt loop of the schedule route: ask the model for a plan, validate
// it, and ask again with the validator's reason when it fails. All attempts
// share one time budget, and one line in the usage log says how it went.

export const SCHEDULE_MAX_ATTEMPTS = 3;

/** With less than this left of the budget, another full-week attempt could not finish. */
export const SCHEDULE_MIN_ATTEMPT_MS = 10_000;

export type ScheduleRepair = {
  validationError: string;
  rejectedCandidate: unknown;
};

export type ScheduleAttempt = {
  /** 1 for the first try. */
  attempt: number;
  /** What is left of the request's time budget. */
  timeoutMs: number;
  /** Why the previous attempt was rejected. */
  repair?: ScheduleRepair;
};

/**
 * Returns the first model answer that passes validation. An error from the
 * model call itself, or a cancelled request, ends the request at once. When no
 * answer passes, the error names only the reasons' codes: what the validator
 * says to the model can name the student's tasks.
 */
export async function generateValidatedSchedule<T>(options: {
  budgetMs: number;
  callModel: (attempt: ScheduleAttempt) => Promise<unknown>;
  validate: (output: unknown) => T;
  /** The incoming request's signal. No attempt starts after it aborts. */
  signal?: AbortSignal;
  now?: () => number;
}): Promise<{ value: T; attempts: number }> {
  const now = options.now ?? Date.now;
  const startedAt = now();
  const rejections: AiPlanRecord["rejections"] = [];
  let attempts = 0;
  let outcome: AiPlanRecord["outcome"] = "failed";
  let repair: ScheduleRepair | undefined;

  try {
    while (attempts < SCHEDULE_MAX_ATTEMPTS) {
      if (options.signal?.aborted) throw new ClaudeCancelledError();
      const remainingMs = startedAt + options.budgetMs - now();
      if (attempts > 0 && remainingMs < SCHEDULE_MIN_ATTEMPT_MS) break;

      attempts += 1;
      const output = await options.callModel({ attempt: attempts, timeoutMs: remainingMs, repair });
      try {
        const value = options.validate(output);
        outcome = "ready";
        return { value, attempts };
      } catch (error) {
        rejections.push(error instanceof PlanRejection ? error.reason : "unknown");
        repair = {
          validationError: error instanceof Error ? error.message : "Unknown validation failure",
          rejectedCandidate: output,
        };
      }
    }
    throw new Error(`No AI plan passed validation: ${rejections.join(", ")}`);
  } catch (error) {
    if (error instanceof ClaudeCancelledError) outcome = "cancelled";
    throw error;
  } finally {
    logAiPlan({ outcome, durationMs: now() - startedAt, attempts, rejections });
  }
}
