import "server-only";

const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const DEFAULT_MODEL = "claude-sonnet-5";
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
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey || apiKey === "replace_with_your_key") {
    throw new ClaudeUnavailableError();
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  const model = modelOverride?.trim() || process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL;
  const supportsAdaptiveThinking =
    model === "claude-sonnet-5" || model === "claude-opus-5";
  const configuredEffort = effortOverride ?? process.env.ANTHROPIC_EFFORT?.trim();
  const thinkingDisabled = configuredEffort === "disabled";
  const effort = new Set(["low", "medium", "high", "xhigh", "max"]).has(
    configuredEffort ?? "",
  )
    ? configuredEffort
    : "low";

  let response: Response;
  try {
    response = await fetch(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: {
        "anthropic-version": ANTHROPIC_VERSION,
        "content-type": "application/json",
        "x-api-key": apiKey,
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        thinking: supportsAdaptiveThinking
          ? thinkingDisabled
            ? { type: "disabled" }
            : { type: "adaptive", display: "omitted" }
          : undefined,
        system,
        messages: [
          {
            role: "user",
            content: JSON.stringify(payload),
          },
        ],
        output_config: {
          effort:
            supportsAdaptiveThinking && !thinkingDisabled ? effort : undefined,
          format: {
            type: "json_schema",
            schema,
          },
        },
      }),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new ClaudeServiceError("Claude request timed out", true);
    }
    throw new ClaudeServiceError("Claude could not be reached", true);
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    const retryable = response.status === 429 || response.status >= 500;
    let providerCode: string | undefined;
    let providerMessage = "Claude request failed";
    try {
      const body = (await response.json()) as {
        error?: { type?: unknown; message?: unknown };
      };
      if (typeof body.error?.type === "string") providerCode = body.error.type;
      if (typeof body.error?.message === "string") {
        providerMessage = body.error.message;
      }
    } catch {
      // Keep the generic message when the provider body is not JSON.
    }
    throw new ClaudeServiceError(
      providerMessage,
      retryable,
      response.status,
      providerCode,
    );
  }

  let message: ClaudeMessageResponse;
  try {
    message = (await response.json()) as ClaudeMessageResponse;
  } catch {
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
