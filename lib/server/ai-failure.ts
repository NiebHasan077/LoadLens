import {
  ClaudeCancelledError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  ClaudeUnavailableError,
} from "./ai-errors.ts";
import { jsonResponse } from "./json-response.ts";

/**
 * What a route answers when the model gave it nothing it can use. `feature`
 * names the route in the server log, and `instead` tells the student how to go
 * on without the AI. The reason stays in the log.
 */
export function aiFailureResponse(
  error: unknown,
  { feature, instead }: { feature: string; instead: string },
): Response {
  if (error instanceof ClaudeCancelledError) {
    // The browser gave up or went away. Nobody reads this answer.
    return jsonResponse({ code: "request_cancelled", message: "The request was cancelled." }, 499);
  }
  if (error instanceof ClaudeUnavailableError) {
    return jsonResponse({ code: "claude_unavailable", message: `The AI is turned off for everybody. ${instead}` }, 503);
  }
  if (error instanceof ClaudeServiceError) {
    return jsonResponse(
      {
        code: "claude_unavailable",
        message: `The AI provider is temporarily unavailable. ${instead}`,
        retryable: error.retryable,
      },
      503,
    );
  }
  if (error instanceof ClaudeRefusalError) {
    console.warn(`AI ${feature} request was declined by the provider`, { category: error.category });
    return jsonResponse(
      { code: "claude_refused", message: `The AI provider declined this request. ${instead}`, retryable: false },
      502,
    );
  }
  if (error instanceof ClaudeTruncatedError) {
    return jsonResponse(
      { code: "claude_truncated", message: `The AI answer was cut off before it finished. ${instead}`, retryable: false },
      502,
    );
  }
  console.warn(`AI ${feature} output failed validation`, {
    errorType: error instanceof Error ? error.name : typeof error,
    reason: error instanceof Error ? error.message : "Unknown validation failure",
  });
  return jsonResponse(
    { code: "invalid_model_output", message: `The AI’s answer could not be validated. ${instead}` },
    502,
  );
}
