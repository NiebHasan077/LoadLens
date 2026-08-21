const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5";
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

type ClaudeMessageResponse = {
  content?: Array<{ type?: string; text?: string }>;
  stop_reason?: string | null;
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
  const retryable = response.status === 408 || response.status === 409 ||
    response.status === 429 || response.status >= 500;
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

async function callAnthropicStructured(
  options: ClaudeStructuredCallOptions,
  apiKey: string,
  model: string,
  effort: ClaudeEffort,
  signal: AbortSignal,
) {
  const supportsAdaptiveThinking =
    model === "claude-sonnet-5" || model === "claude-opus-5";
  const thinkingDisabled = effort === "disabled";
  const response = await fetch(ANTHROPIC_MESSAGES_URL, {
    method: "POST",
    headers: {
      "anthropic-version": ANTHROPIC_VERSION,
      "content-type": "application/json",
      "x-api-key": apiKey,
    },
    body: JSON.stringify({
      model,
      max_tokens: options.maxTokens,
      thinking: supportsAdaptiveThinking
        ? thinkingDisabled
          ? { type: "disabled" }
          : { type: "adaptive", display: "omitted" }
        : undefined,
      system: options.system,
      messages: [
        {
          role: "user",
          content: JSON.stringify(options.payload),
        },
      ],
      output_config: {
        effort: supportsAdaptiveThinking && !thinkingDisabled ? effort : undefined,
        format: {
          type: "json_schema",
          schema: options.schema,
        },
      },
    }),
    signal,
  });

  if (!response.ok) {
    throw await providerFailure(response, "Claude request failed");
  }

  let message: ClaudeMessageResponse;
  try {
    message = (await response.json()) as ClaudeMessageResponse;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") throw error;
    throw new ClaudeOutputError("Claude returned an unreadable response");
  }

  if (message.stop_reason !== "end_turn") {
    throw new ClaudeOutputError(
      `Claude did not complete the response (${message.stop_reason ?? "unknown stop reason"})`,
    );
  }
  const text = message.content?.find((block) => block.type === "text")?.text;
  if (!text) throw new ClaudeOutputError("Claude returned no structured output");

  try {
    return JSON.parse(text);
  } catch {
    throw new ClaudeOutputError("Claude returned invalid structured output");
  }
}

export class ClaudeUnavailableError extends Error {
  constructor(message = "Claude is not configured") {
    super(message);
    this.name = "ClaudeUnavailableError";
  }
}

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

export class ClaudeOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClaudeOutputError";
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

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const model = modelOverride?.trim() || (
    provider === "openrouter"
      ? process.env.OPENROUTER_MODEL?.trim() || OPENROUTER_DEFAULT_MODEL
      : process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL
  );
  const configuredEffort = effortOverride ?? (
    provider === "openrouter"
      ? process.env.OPENROUTER_EFFORT?.trim()
      : process.env.ANTHROPIC_EFFORT?.trim()
  );
  const effort = validEffort(configuredEffort);

  try {
    return provider === "openrouter"
      ? await callOpenRouterStructured(options, apiKey, model, effort, controller.signal)
      : await callAnthropicStructured(options, apiKey, model, effort, controller.signal);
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
