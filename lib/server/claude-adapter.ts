import Anthropic from "@anthropic-ai/sdk";
import {
  ClaudeCancelledError,
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  isRetryableStatus,
} from "./ai-errors.ts";
import type { ClaudeEffortLevel } from "./ai-route-settings.ts";
import {
  type AiRequestUsage,
  emptyRequestUsage,
  replyName,
  tokenCount,
} from "./ai-usage-log.ts";

// The one place LoadLens calls the Claude API. It asks for one structured
// answer through the official SDK and turns every outcome into either parsed
// JSON or one of the errors in ai-errors.ts.

// Current Claude models always think, and thinking counts toward max_tokens.
// A ceiling sized for the answer alone would cut the JSON off mid-way, so no
// request goes out with less room than this, whatever the caller asked for.
export const CLAUDE_MIN_OUTPUT_TOKENS = 2_000;

// An answer cut off at the output limit is asked for once more with this many
// times the room. There is no third request.
export const CLAUDE_TRUNCATION_RETRY_FACTOR = 2;

// When a safety classifier declines a request, the API re-runs it on the
// fallback model Anthropic recommends for that kind of refusal, inside the
// same call. A request that every model declines still ends as a refusal.
const REFUSAL_FALLBACK_BETA = "server-side-fallback-2026-07-01";

export type ClaudeAdapterRequest = {
  apiKey: string;
  model: string;
  effort: ClaudeEffortLevel;
  system: string;
  /** The part of the student's data that the next request is likely to repeat. */
  repeatedPayload?: Readonly<Record<string, unknown>>;
  payload: Readonly<Record<string, unknown>>;
  schema: Readonly<Record<string, unknown>>;
  maxTokens: number;
  timeoutMs: number;
  /** The caller's signal. When it aborts, the request to Claude stops. */
  signal?: AbortSignal;
  /** Told about every request this call sends, answered or failed. */
  onUsage?: (usage: AiRequestUsage) => void;
};

const CLAUDE_API_URL = "https://api.anthropic.com";

/**
 * The SDK's own retries are off on purpose. Its time limit applies to each
 * try, so a retried request could run for several times the route's one time
 * budget, and it would repeat inside the routes' repair loops. A failed
 * request is reported at once instead: the fallback provider covers a busy
 * Claude when one is configured, and otherwise the student asks again.
 */
export const CLAUDE_SDK_RETRIES = 0;

function toLoadLensError(error: unknown) {
  if (error instanceof Anthropic.APIUserAbortError) return new ClaudeCancelledError();
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return new ClaudeServiceError("AI provider request timed out", true, undefined, undefined, true);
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

type ClaudeMessage = Anthropic.Beta.Messages.BetaMessage;

function replyUsage(message: ClaudeMessage, usage: AiRequestUsage) {
  // A proxy can answer 200 with a body that is not a Messages reply.
  if (typeof message !== "object" || message === null) return;
  usage.servedModel = replyName(message.model);
  usage.stopReason = replyName(message.stop_reason);
  usage.inputTokens = tokenCount(message.usage?.input_tokens);
  usage.outputTokens = tokenCount(message.usage?.output_tokens);
  usage.cachedInputTokens = tokenCount(message.usage?.cache_read_input_tokens);
  usage.cacheWriteInputTokens = tokenCount(message.usage?.cache_creation_input_tokens);
}

/** Everything up to a block with this marker can be read from the prompt cache for the next five minutes. */
const CACHE_MARKER = { cache_control: { type: "ephemeral" } } as const;

/** The student's data, with what the next request is likely to repeat in a block of its own before the rest. */
function userContent({ payload, repeatedPayload }: ClaudeAdapterRequest) {
  const block = (part: object) => ({ type: "text", text: JSON.stringify(part) }) as const;
  return repeatedPayload
    ? [{ ...block(repeatedPayload), ...CACHE_MARKER }, block(payload)]
    : JSON.stringify(payload);
}

async function sendOnce(
  request: ClaudeAdapterRequest,
  maxTokens: number,
  timeoutMs: number,
  retry: number,
): Promise<ClaudeMessage> {
  const startedAt = Date.now();
  const usage = emptyRequestUsage(retry);
  try {
    // Every setting is passed explicitly. Left alone, the SDK would take its
    // key, base URL, log level and tracing from ANTHROPIC_* environment
    // variables, which could redirect the request or log the student's data.
    // It has no option to leave out the headers in ANTHROPIC_CUSTOM_HEADERS,
    // which go with the request, and so to the Claude API only.
    const client = new Anthropic({
      apiKey: request.apiKey,
      baseURL: CLAUDE_API_URL,
      maxRetries: CLAUDE_SDK_RETRIES,
      logLevel: "warn",
      openTelemetry: false,
    });
    const message = await client.beta.messages.create(
      {
        model: request.model,
        max_tokens: maxTokens,
        thinking: { type: "adaptive" },
        // Each route's system prompt is fixed, and the student's data follows
        // it in the user message, so the prompt can be served from the cache
        // (S4). One under the model's minimum, 512 tokens on Claude Opus 5.5,
        // is simply not cached.
        system: [{ type: "text", text: request.system, ...CACHE_MARKER }],
        messages: [{ role: "user", content: userContent(request) }],
        output_config: {
          effort: request.effort,
          format: { type: "json_schema", schema: request.schema },
        },
        betas: [REFUSAL_FALLBACK_BETA],
        fallbacks: "default",
      },
      { timeout: timeoutMs, signal: request.signal },
    );
    replyUsage(message, usage);
    return message;
  } catch (error) {
    // Once the caller has cancelled, whatever the SDK reports is a cancel.
    // It names an abort as one only while it waits for the reply's headers.
    const failure = request.signal?.aborted
      ? new ClaudeCancelledError()
      : toLoadLensError(error);
    usage.error = failure.name;
    usage.status = failure instanceof ClaudeServiceError ? failure.status ?? null : null;
    throw failure;
  } finally {
    usage.latencyMs = Date.now() - startedAt;
    request.onUsage?.(usage);
  }
}

function isTruncated(message: ClaudeMessage) {
  return typeof message === "object" && message !== null &&
    message.stop_reason === "max_tokens";
}

function readStructuredOutput(message: ClaudeMessage): unknown {
  // A proxy can answer 200 with a body that is not a Messages reply.
  if (typeof message !== "object" || message === null || !Array.isArray(message.content)) {
    throw new ClaudeOutputError("Claude returned an unreadable response");
  }
  if (message.stop_reason === "refusal") {
    const details = message.stop_details;
    throw new ClaudeRefusalError(details?.type === "refusal" ? details.category : null);
  }
  if (message.stop_reason === "max_tokens") throw new ClaudeTruncatedError();
  if (message.stop_reason !== "end_turn") {
    throw new ClaudeOutputError(
      `Claude did not complete the response (${message.stop_reason ?? "unknown stop reason"})`,
    );
  }
  // After a refusal fallback, a `fallback` block marks where another model
  // took over. Only what follows the last one is the answer.
  const takeover = message.content.map((block) => block.type).lastIndexOf("fallback");
  const textBlock = message.content.slice(takeover + 1).find((block) => block.type === "text");
  if (!textBlock || textBlock.type !== "text" || !textBlock.text) {
    throw new ClaudeOutputError("Claude returned no structured output");
  }
  try {
    return JSON.parse(textBlock.text);
  } catch {
    throw new ClaudeOutputError("Claude returned invalid structured output");
  }
}

export async function callClaudeMessages(
  request: ClaudeAdapterRequest,
): Promise<unknown> {
  const startedAt = Date.now();
  const maxTokens = Math.max(request.maxTokens, CLAUDE_MIN_OUTPUT_TOKENS);
  let message = await sendOnce(request, maxTokens, request.timeoutMs, 0);

  if (isTruncated(message)) {
    // Both attempts share the caller's one time budget. A longer answer needs
    // at least as long as the first attempt took, so with less than that left
    // the retry could only time out, and the truncation is reported instead.
    const elapsedMs = Date.now() - startedAt;
    const remainingMs = request.timeoutMs - elapsedMs;
    if (remainingMs >= elapsedMs) {
      if (request.signal?.aborted) throw new ClaudeCancelledError();
      message = await sendOnce(
        request,
        maxTokens * CLAUDE_TRUNCATION_RETRY_FACTOR,
        remainingMs,
        1,
      );
    }
  }
  return readStructuredOutput(message);
}
