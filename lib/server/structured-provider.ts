import {
  ClaudeOutputError,
  ClaudeServiceError,
  ClaudeUnavailableError,
  isRetryableStatus,
} from "./ai-errors.ts";
import { callClaudeMessages, DEFAULT_CLAUDE_MODEL } from "./claude-adapter.ts";

export {
  ClaudeOutputError,
  ClaudeServiceError,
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
  system: string;
  payload: unknown;
  schema: JsonSchema;
  maxTokens: number;
  model?: string;
  effort?: ClaudeEffort;
  timeoutMs?: number;
};

type OpenRouterMessageResponse = {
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

type StructuredProvider = "openrouter" | "anthropic";

function usableSecret(value: string | undefined, placeholder: string) {
  const secret = value?.trim();
  return secret && secret !== placeholder ? secret : null;
}

function resolveProvider(): { provider: StructuredProvider; apiKey: string } {
  const openRouterKey = usableSecret(
    process.env.OPENROUTER_API_KEY,
    "replace_with_your_openrouter_key",
  );
  if (openRouterKey) return { provider: "openrouter", apiKey: openRouterKey };

  const anthropicKey = usableSecret(
    process.env.ANTHROPIC_API_KEY,
    "replace_with_your_key",
  );
  if (anthropicKey) return { provider: "anthropic", apiKey: anthropicKey };

  throw new ClaudeUnavailableError("No server-side AI provider is configured");
}

function validEffort(value: string | undefined): ClaudeEffort {
  return new Set(["disabled", "low", "medium", "high", "xhigh", "max"]).has(
    value ?? "",
  )
    ? value as ClaudeEffort
    : "low";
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
) {
  const reasoningEnabled = effort !== "disabled";
  // OpenRouter counts hidden reasoning inside max_tokens. Reserve modest room
  // for it without the former 2x expansion, which routinely exceeded the
  // interactive request timeout on long schedule responses.
  const providerMaxTokens = reasoningEnabled
    ? Math.max(Math.ceil(options.maxTokens * 1.6), 2_400)
    : options.maxTokens;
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
    throw await providerFailure(response, "OpenRouter request failed");
  }

  let message: OpenRouterMessageResponse;
  try {
    message = (await response.json()) as OpenRouterMessageResponse;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ClaudeOutputError("OpenRouter returned an unreadable response");
  }
  const choice = message.choices?.[0];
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
  system,
  payload,
  schema,
  maxTokens,
  model: modelOverride,
  effort: effortOverride,
  timeoutMs = REQUEST_TIMEOUT_MS,
}: ClaudeStructuredCallOptions): Promise<unknown> {
  const options = {
    system,
    payload,
    schema,
    maxTokens,
    model: modelOverride,
    effort: effortOverride,
    timeoutMs,
  };
  const { provider, apiKey } = resolveProvider();

  const model = modelOverride?.trim() || (
    provider === "openrouter"
      ? process.env.OPENROUTER_MODEL?.trim() || OPENROUTER_DEFAULT_MODEL
      : process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_CLAUDE_MODEL
  );
  const configuredEffort = effortOverride ?? (
    provider === "openrouter"
      ? process.env.OPENROUTER_EFFORT?.trim()
      : process.env.ANTHROPIC_EFFORT?.trim()
  );
  const effort = validEffort(configuredEffort);

  if (provider === "anthropic") {
    return callClaudeMessages({
      apiKey,
      model,
      // Current Claude models cannot turn thinking off, so the lowest effort
      // stands in for the "disabled" level.
      effort: effort === "disabled" ? "low" : effort,
      system,
      payload,
      schema,
      maxTokens,
      timeoutMs,
    });
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await callOpenRouterStructured(options, apiKey, model, effort, controller.signal);
  } catch (error) {
    if (
      error instanceof ClaudeServiceError ||
      error instanceof ClaudeOutputError
    ) {
      throw error;
    }
    if (error instanceof Error && error.name === "AbortError") {
      throw new ClaudeServiceError("AI provider request timed out", true);
    }
    throw new ClaudeServiceError("AI provider could not be reached", true);
  } finally {
    clearTimeout(timeout);
  }
}
