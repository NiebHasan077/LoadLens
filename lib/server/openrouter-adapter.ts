import {
  ClaudeCancelledError,
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  isRetryableStatus,
} from "./ai-errors.ts";
import type { AiEffortSetting } from "./ai-route-settings.ts";
import {
  type AiRequestUsage,
  emptyRequestUsage,
  replyName,
  tokenCount,
} from "./ai-usage-log.ts";

// The one place LoadLens calls OpenRouter. Like the Claude adapter, it asks
// for one structured answer and turns every outcome into either parsed JSON
// or one of the errors in ai-errors.ts.

const OPENROUTER_CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";

export type OpenRouterAdapterRequest = {
  apiKey: string;
  model: string;
  effort: AiEffortSetting;
  system: string;
  payload: unknown;
  schema: Readonly<Record<string, unknown>>;
  maxTokens: number;
  timeoutMs: number;
  /** The caller's signal. When it aborts, the request to OpenRouter stops. */
  signal?: AbortSignal;
  /** Sent as OpenRouter's attribution headers. */
  siteUrl: string;
  appName: string;
  /** Told about the request this call sends, answered or failed. */
  onUsage?: (usage: AiRequestUsage) => void;
};

type OpenRouterContent =
  | string
  | Array<{ type?: string; text?: string }>
  | null
  | undefined;

type OpenRouterMessageResponse = {
  model?: unknown;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown } | null;
  } | null;
  choices?: Array<{
    finish_reason?: string | null;
    message?: { content?: OpenRouterContent };
  }>;
};

function structuredText(value: OpenRouterContent) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  const text = value
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
  return text || null;
}

async function providerFailure(response: Response, fallbackMessage: string) {
  const retryable = isRetryableStatus(response.status);
  let providerCode: string | undefined;
  let providerMessage = fallbackMessage;
  try {
    const body = (await response.json()) as {
      error?: { code?: unknown; type?: unknown; message?: unknown };
    };
    const rawCode = body.error?.code ?? body.error?.type;
    if (typeof rawCode === "string" || typeof rawCode === "number") {
      providerCode = String(rawCode);
    }
    if (typeof body.error?.message === "string") {
      providerMessage = body.error.message;
    }
  } catch {
    // Keep the generic message when the provider body is not JSON.
  }
  return new ClaudeServiceError(
    providerMessage,
    retryable,
    response.status,
    providerCode,
  );
}

async function send(
  request: OpenRouterAdapterRequest,
  signal: AbortSignal,
  usage: AiRequestUsage,
) {
  const reasoningEnabled = request.effort !== "disabled";
  // OpenRouter counts hidden reasoning inside max_tokens. Reserve modest room
  // for it without the former 2x expansion, which routinely exceeded the
  // interactive request timeout on long schedule responses.
  const providerMaxTokens = reasoningEnabled
    ? Math.max(Math.ceil(request.maxTokens * 1.6), 2_400)
    : request.maxTokens;
  const response = await fetch(OPENROUTER_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${request.apiKey}`,
      "content-type": "application/json",
      "HTTP-Referer": request.siteUrl,
      "X-OpenRouter-Title": request.appName,
    },
    body: JSON.stringify({
      model: request.model,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: JSON.stringify(request.payload) },
      ],
      max_tokens: providerMaxTokens,
      reasoning: reasoningEnabled
        ? { effort: request.effort, exclude: true }
        : { effort: "none", exclude: true },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "loadlens_response",
          strict: true,
          schema: request.schema,
        },
      },
      provider: {
        require_parameters: true,
        data_collection: "deny",
      },
      stream: false,
    }),
    signal,
  });

  if (!response.ok) {
    const failure = await providerFailure(response, "OpenRouter request failed");
    usage.status = response.status;
    usage.error = failure.name;
    throw failure;
  }

  let message: OpenRouterMessageResponse;
  try {
    message = (await response.json()) as OpenRouterMessageResponse;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    usage.error = "ClaudeOutputError";
    throw new ClaudeOutputError("OpenRouter returned an unreadable response");
  }
  const choice = message.choices?.[0];
  usage.servedModel = replyName(message.model);
  usage.stopReason = replyName(choice?.finish_reason);
  usage.inputTokens = tokenCount(message.usage?.prompt_tokens);
  usage.outputTokens = tokenCount(message.usage?.completion_tokens);
  usage.cachedInputTokens = tokenCount(message.usage?.prompt_tokens_details?.cached_tokens);

  // The same two outcomes the Claude adapter singles out, under OpenRouter's names.
  if (choice?.finish_reason === "content_filter") throw new ClaudeRefusalError();
  if (choice?.finish_reason === "length") throw new ClaudeTruncatedError();
  if (choice?.finish_reason !== "stop") {
    throw new ClaudeOutputError(
      `OpenRouter did not complete the response (${choice?.finish_reason ?? "unknown stop reason"})`,
    );
  }
  const text = structuredText(choice.message?.content);
  if (!text) throw new ClaudeOutputError("OpenRouter returned no structured output");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ClaudeOutputError("OpenRouter returned invalid structured output");
  }
}

export async function callOpenRouterChat(
  request: OpenRouterAdapterRequest,
): Promise<unknown> {
  if (request.signal?.aborted) throw new ClaudeCancelledError();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), request.timeoutMs);
  // The request stops at its time limit or when the caller cancels.
  const signal = request.signal
    ? AbortSignal.any([controller.signal, request.signal])
    : controller.signal;
  const startedAt = Date.now();
  const usage = emptyRequestUsage();
  try {
    return await send(request, signal, usage);
  } catch (error) {
    if (request.signal?.aborted) {
      usage.error = "ClaudeCancelledError";
      throw new ClaudeCancelledError();
    }
    if (
      error instanceof ClaudeServiceError ||
      error instanceof ClaudeOutputError
    ) {
      throw error;
    }
    usage.error = "ClaudeServiceError";
    if (error instanceof Error && error.name === "AbortError") {
      throw new ClaudeServiceError("AI provider request timed out", true, undefined, undefined, true);
    }
    throw new ClaudeServiceError("AI provider could not be reached", true);
  } finally {
    clearTimeout(timeout);
    usage.latencyMs = Date.now() - startedAt;
    request.onUsage?.(usage);
  }
}
