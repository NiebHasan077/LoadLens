// The failures an AI call can end in. The routes map them to HTTP responses:
// unavailable and service errors become 503, output errors 502. A refusal and
// a truncated answer are output errors with their own class, so a route can
// say what happened and can keep them out of any retry or repair loop.

/** The settings name no provider that can answer, so no call was made. */
export class ClaudeUnavailableError extends Error {
  constructor() {
    super("No AI provider is configured");
    this.name = "ClaudeUnavailableError";
  }
}

/** The provider could not be reached or answered with an error. */
export class ClaudeServiceError extends Error {
  readonly retryable: boolean;
  readonly status?: number;
  readonly providerCode?: string;
  /** True when the request ran out of time before the provider answered. */
  readonly timedOut: boolean;

  constructor(
    message: string,
    retryable = false,
    status?: number,
    providerCode?: string,
    timedOut = false,
  ) {
    super(message);
    this.name = "ClaudeServiceError";
    this.retryable = retryable;
    this.status = status;
    this.providerCode = providerCode;
    this.timedOut = timedOut;
  }
}

/**
 * The caller's own signal aborted: the student's browser gave up or went
 * away. Nothing retries it and no other provider is asked.
 */
export class ClaudeCancelledError extends Error {
  constructor() {
    super("The request was cancelled");
    this.name = "ClaudeCancelledError";
  }
}

/** The provider answered, but not with usable structured output. */
export class ClaudeOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeOutputError";
  }
}

/**
 * The provider declined the request for policy reasons. Sending the same
 * request again gets the same answer, so nothing retries it.
 */
export class ClaudeRefusalError extends ClaudeOutputError {
  /** The provider's policy category, when it names one. Never shown to students. */
  readonly category: string | null;

  constructor(category: string | null = null) {
    super("Claude declined this request");
    this.name = "ClaudeRefusalError";
    this.category = category;
  }
}

/** The answer hit the output limit and was cut off, also after the larger retry. */
export class ClaudeTruncatedError extends ClaudeOutputError {
  constructor() {
    super("Claude's answer was cut off at the output limit");
    this.name = "ClaudeTruncatedError";
  }
}

/** Statuses worth trying again later: timeouts, conflicts, rate limits, server faults. */
export function isRetryableStatus(status: number) {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}
