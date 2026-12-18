import { ClaudeCancelledError } from "./ai-errors.ts";

// The attempt loop of the schedule route: ask the model for a plan, validate
// it, and ask again with the validator's reason when it fails. All attempts
// share one time budget.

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
 * model call itself, or a cancelled request, ends the request at once. When no answer passes, the last
 * validation reason is thrown.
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
  const deadline = now() + options.budgetMs;
  let repair: ScheduleRepair | undefined;
  let lastValidationError = "Unknown validation failure";

  for (let attempt = 1; attempt <= SCHEDULE_MAX_ATTEMPTS; attempt += 1) {
    if (options.signal?.aborted) throw new ClaudeCancelledError();
    const remainingMs = deadline - now();
    if (attempt > 1 && remainingMs < SCHEDULE_MIN_ATTEMPT_MS) break;

    const output = await options.callModel({ attempt, timeoutMs: remainingMs, repair });
    try {
      return { value: options.validate(output), attempts: attempt };
    } catch (error) {
      lastValidationError =
        error instanceof Error ? error.message : "Unknown validation failure";
      repair = { validationError: lastValidationError, rejectedCandidate: output };
    }
  }

  throw new Error(lastValidationError);
}
