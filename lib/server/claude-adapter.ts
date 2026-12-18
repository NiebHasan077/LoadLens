import Anthropic from "@anthropic-ai/sdk";
import {
  ClaudeOutputError,
  ClaudeServiceError,
  isRetryableStatus,
} from "./ai-errors.ts";

// The one place LoadLens calls the Claude API. It sends a single
// structured-output request through the official SDK and turns every outcome
// into either parsed JSON or one of the errors in ai-errors.ts.

export const DEFAULT_CLAUDE_MODEL = "claude-opus-5-5";

// Current Claude models always think, and thinking counts toward max_tokens.
// A ceiling sized for the answer alone would cut the JSON off mid-way, so no
// request goes out with less room than this.
export const CLAUDE_MIN_OUTPUT_TOKENS = 2_000;

export type ClaudeAdapterEffort = "low" | "medium" | "high" | "xhigh" | "max";

export type ClaudeAdapterRequest = {
  apiKey: string;
  model: string;
  effort: ClaudeAdapterEffort;
  system: string;
  payload: unknown;
  schema: Readonly<Record<string, unknown>>;
  maxTokens: number;
  timeoutMs: number;
};

const CLAUDE_API_URL = "https://api.anthropic.com";

function toLoadLensError(error: unknown) {
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ClaudeServiceError("AI provider request timed out", true);
  }
  if (error instanceof Anthropic.APIError && typeof error.status === "number") {
    return new ClaudeServiceError(
      error.apiMessage ?? "Claude request failed",
      isRetryableStatus(error.status),
      error.status,
      error.type ?? undefined,
    );
  }
  // The SDK parses the reply body itself, so a 200 whose JSON is broken
  // surfaces here. Claude answered, but not with anything usable.
  if (error instanceof SyntaxError) {
    return new ClaudeOutputError("Claude returned an unreadable response");
  }
  return new ClaudeServiceError("AI provider could not be reached", true);
}

export async function callClaudeMessages(
  request: ClaudeAdapterRequest,
): Promise<unknown> {
  let message: Anthropic.Message;
  try {
    // Every setting is passed explicitly. Left alone, the SDK would take its
    // key, base URL, log level and tracing from ANTHROPIC_* environment
    // variables, which could redirect the request or log the student's data.
    // Retries stay off: the routes own the retry policy, and a hidden retry
    // would multiply the cost of their repair loops.
    const client = new Anthropic({
      apiKey: request.apiKey,
      baseURL: CLAUDE_API_URL,
      maxRetries: 0,
      logLevel: "warn",
      openTelemetry: false,
    });
    message = await client.messages.create(
      {
        model: request.model,
        max_tokens: Math.max(request.maxTokens, CLAUDE_MIN_OUTPUT_TOKENS),
        thinking: { type: "adaptive" },
        system: request.system,
        messages: [{ role: "user", content: JSON.stringify(request.payload) }],
        output_config: {
          effort: request.effort,
          format: { type: "json_schema", schema: request.schema },
        },
      },
      { timeout: request.timeoutMs },
    );
  } catch (error) {
    throw toLoadLensError(error);
  }

  // A proxy can answer 200 with a body that is not a Messages reply.
  if (typeof message !== "object" || message === null || !Array.isArray(message.content)) {
    throw new ClaudeOutputError("Claude returned an unreadable response");
  }
  if (message.stop_reason !== "end_turn") {
    throw new ClaudeOutputError(
      `Claude did not complete the response (${message.stop_reason ?? "unknown stop reason"})`,
    );
  }
  const textBlock = message.content.find((block) => block.type === "text");
  if (!textBlock || textBlock.type !== "text" || !textBlock.text) {
    throw new ClaudeOutputError("Claude returned no structured output");
  }
  try {
    return JSON.parse(textBlock.text);
  } catch {
    throw new ClaudeOutputError("Claude returned invalid structured output");
  }
}
