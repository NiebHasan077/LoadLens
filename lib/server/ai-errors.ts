// The three failures an AI call can end in. The routes map them to HTTP
// responses: unavailable and service errors become 503, output errors 502.

/** No provider is configured, so no call was made. */
export class ClaudeUnavailableError extends Error {
  constructor(message = "Claude is not configured") {
    super(message);
    this.name = "ClaudeUnavailableError";
  }
}

/** The provider could not be reached or answered with an error. */
export class ClaudeServiceError extends Error {
  readonly retryable: boolean;
  readonly status?: number;
  readonly providerCode?: string;

  constructor(
    message: string,
    retryable = false,
    status?: number,
    providerCode?: string,
  ) {
    super(message);
    this.name = "ClaudeServiceError";
    this.retryable = retryable;
    this.status = status;
    this.providerCode = providerCode;
  }
}

/** The provider answered, but not with usable structured output. */
export class ClaudeOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeOutputError";
  }
}

/** Statuses worth trying again later: timeouts, conflicts, rate limits, server faults. */
export function isRetryableStatus(status: number) {
  return status === 408 || status === 409 || status === 429 || status >= 500;
}
