import {
  ClaudeOutputError,
  ClaudeServiceError,
  isRetryableStatus,
} from "./ai-errors.ts";
import { resolveAiProvider } from "./ai-provider.ts";
import {
  type AiRoute,
  CLAUDE_ROUTE_SETTINGS,
  type ClaudeEffortLevel,
  DEFAULT_CLAUDE_MODEL,
} from "./ai-route-settings.ts";
import {
  type AiRequestUsage,
  emptyRequestUsage,
  logAiUsage,
  replyName,
  tokenCount,
} from "./ai-usage-log.ts";
import { callClaudeMessages } from "./claude-adapter.ts";

export {
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  ClaudeUnavailableError,
} from "./ai-errors.ts";

const OPENROUTER_CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";
const OPENROUTER_DEFAULT_MODEL = "google/gemini-3.7-flash";
const OPENROUTER_DEFAULT_REFERER =
  "https://loadlens-student-planner.niebhasanneom0.chatgpt.site/";
const REQUEST_TIMEOUT_MS = 120_000;

type JsonSchema = Readonly<Record<string, unknown>>;
export type ClaudeEffort = "disabled" | "low" | "medium" | "high" | "xhigh" | "max";

export type ClaudeStructuredCallOptions = {
  /** Which route is calling. It selects the Claude effort and output limit. */
  route: AiRoute;
  system: string;
  payload: unknown;
  schema: JsonSchema;
  /** Output limit for the OpenRouter path only. Claude takes its limit from the route. */
  openRouterMaxTokens: number;
  model?: string;
  effort?: ClaudeEffort;
  timeoutMs?: number;
  /** The caller's own attempt number, for the usage log. Starts at 1. */
  attempt?: number;
};

type OpenRouterMessageResponse = {
  model?: unknown;
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown } | null;
  } | null;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | Array<{ type?: string; text?: string }> | null;
    };
  }>;
};
type OpenRouterContent =
  | string
  | Array<{ type?: string; text?: string }>
  | null
  | undefined;

const EFFORT_LEVELS = new Set(["disabled", "low", "medium", "high", "xhigh", "max"]);

function validEffort(value: string | undefined): ClaudeEffort {
  return EFFORT_LEVELS.has(value ?? "") ? value as ClaudeEffort : "low";
}

function knownEffort(value: string | undefined): ClaudeEffort | undefined {
  const level = value?.trim().toLowerCase();
  return level && EFFORT_LEVELS.has(level) ? level as ClaudeEffort : undefined;
}

/**
 * The effort Claude is asked for: the call's own, else ANTHROPIC_EFFORT where
 * the route reads it, else the route's default. A value that is not a known
 * level is skipped, so it can never reach the API. Current Claude models
 * cannot turn thinking off, so the lowest effort stands in for "disabled".
 */
function claudeEffortFor(
  route: AiRoute,
  override: ClaudeEffort | undefined,
): ClaudeEffortLevel {
  const settings = CLAUDE_ROUTE_SETTINGS[route];
  const chosen = knownEffort(override) ??
    (settings.readsEffortSetting ? knownEffort(process.env.ANTHROPIC_EFFORT) : undefined) ??
    settings.effort;
  return chosen === "disabled" ? "low" : chosen;
}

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

async function callOpenRouterStructured(
  options: ClaudeStructuredCallOptions,
  apiKey: string,
  model: string,
  effort: ClaudeEffort,
  signal: AbortSignal,
  usage: AiRequestUsage,
) {
  const reasoningEnabled = effort !== "disabled";
  // OpenRouter counts hidden reasoning inside max_tokens. Reserve modest room
  // for it without the former 2x expansion, which routinely exceeded the
  // interactive request timeout on long schedule responses.
  const providerMaxTokens = reasoningEnabled
    ? Math.max(Math.ceil(options.openRouterMaxTokens * 1.6), 2_400)
    : options.openRouterMaxTokens;
  const response = await fetch(OPENROUTER_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: {
      authorization: `Bearer ${apiKey}`,
      "content-type": "application/json",
      "HTTP-Referer": process.env.OPENROUTER_SITE_URL?.trim() || OPENROUTER_DEFAULT_REFERER,
      "X-OpenRouter-Title": process.env.OPENROUTER_APP_NAME?.trim() || "LoadLens",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: options.system },
        { role: "user", content: JSON.stringify(options.payload) },
      ],
      max_tokens: providerMaxTokens,
      reasoning: reasoningEnabled
        ? { effort, exclude: true }
        : { effort: "none", exclude: true },
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "loadlens_response",
          strict: true,
          schema: options.schema,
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
  if (choice?.finish_reason !== "stop") {
    throw new ClaudeOutputError(
      `OpenRouter did not complete the response (${choice?.finish_reason ?? "unknown stop reason"})`,
    );
  }
  const text = structuredText(choice.message?.content);
  if (!text) throw new ClaudeOutputError("OpenRouter returned no structured output");
  try {
    return JSON.parse(text);
  } catch {
    throw new ClaudeOutputError("OpenRouter returned invalid structured output");
  }
}

export async function callClaudeStructured({
  route,
  system,
  payload,
  schema,
  openRouterMaxTokens,
  model: modelOverride,
  effort: effortOverride,
  timeoutMs = REQUEST_TIMEOUT_MS,
  attempt = 1,
}: ClaudeStructuredCallOptions): Promise<unknown> {
  const options = {
    route,
    system,
    payload,
    schema,
    openRouterMaxTokens,
    model: modelOverride,
    effort: effortOverride,
    timeoutMs,
  };
  const { provider, apiKey } = resolveAiProvider(process.env);

  const model = modelOverride?.trim() || (
    provider === "openrouter"
      ? process.env.OPENROUTER_MODEL?.trim() || OPENROUTER_DEFAULT_MODEL
      : process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_CLAUDE_MODEL
  );
  if (provider === "claude") {
    const claudeEffort = claudeEffortFor(route, effortOverride);
    return callClaudeMessages({
      apiKey,
      model,
      effort: claudeEffort,
      system,
      payload,
      schema,
      maxTokens: CLAUDE_ROUTE_SETTINGS[route].maxTokens,
      timeoutMs,
      onUsage: (usage) =>
        logAiUsage({
          event: "ai_call",
          route,
          provider,
          model,
          effort: claudeEffort,
          attempt,
          ...usage,
        }),
    });
  }

  const effort = validEffort(effortOverride ?? process.env.OPENROUTER_EFFORT?.trim());
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const usage = emptyRequestUsage();
  try {
    return await callOpenRouterStructured(
      options,
      apiKey,
      model,
      effort,
      controller.signal,
      usage,
    );
  } catch (error) {
    if (
      error instanceof ClaudeServiceError ||
      error instanceof ClaudeOutputError
    ) {
      throw error;
    }
    usage.error = "ClaudeServiceError";
    if (error instanceof Error && error.name === "AbortError") {
      throw new ClaudeServiceError("AI provider request timed out", true);
    }
    throw new ClaudeServiceError("AI provider could not be reached", true);
  } finally {
    clearTimeout(timeout);
    usage.latencyMs = Date.now() - startedAt;
    logAiUsage({ event: "ai_call", route, provider, model, effort, attempt, ...usage });
  }
}
