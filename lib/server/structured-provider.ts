import { loadLensSettings } from "../../db/runtime-env.ts";
import { AI_REQUEST_BUDGET_MS } from "../loadlens/ai-time-budgets.ts";
import { ClaudeCancelledError, ClaudeServiceError, ClaudeUnavailableError } from "./ai-errors.ts";
import { type AiProviderChoice, aiProvidersFor } from "./ai-provider.ts";
import { type AiRoute, CLAUDE_ROUTE_SETTINGS } from "./ai-route-settings.ts";
import { type AiRequestUsage, logAiUsage } from "./ai-usage-log.ts";
import { callClaudeMessages } from "./claude-adapter.ts";
import { callOpenRouterChat } from "./openrouter-adapter.ts";

// The one interface the routes call for a structured model answer. It sends the
// request to the provider that the settings name for the route, through that
// provider's adapter, and turns to the fallback provider only when the primary
// was rate limited, overloaded or timed out. Everything else the primary says is
// final: a validation failure, a refusal or an answer that stays truncated never
// goes to the other provider.

export {
  ClaudeCancelledError,
  ClaudeOutputError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  ClaudeUnavailableError,
} from "./ai-errors.ts";

const OPENROUTER_DEFAULT_REFERER =
  "https://loadlens-student-planner.niebhasanneom0.chatgpt.site/";

// With a fallback configured, the primary provider may use this share of the
// time budget. The rest is kept for the fallback.
const PRIMARY_SHARE_WITH_FALLBACK = 2 / 3;

// With less than this left of the caller's time budget, a fallback call
// could not finish, so it is not started.
const MIN_FALLBACK_BUDGET_MS = 1_000;

// How a provider says that it has no room for a request: its own time limit (408
// and 504), a rate limit (429), or an overload (503 at OpenRouter, 529 at Claude).
const BUSY_STATUSES: readonly number[] = [408, 429, 503, 504, 529];

type JsonSchema = Readonly<Record<string, unknown>>;

/** A part of what a request tells a model about the student. */
type Payload = Readonly<Record<string, unknown>>;

export type ClaudeStructuredCallOptions = {
  /** Which route is calling. It selects each provider's settings for the call. */
  route: AiRoute;
  system: string;
  /**
   * What the next request is likely to repeat letter for letter, such as the week
   * that a chat is about. It goes before the payload, where Claude can read it from
   * its prompt cache, for much less than the first time.
   */
  repeatedPayload?: Payload;
  payload: Payload;
  schema: JsonSchema;
  /** Output limit on OpenRouter. Claude takes its limit from the route. */
  openRouterMaxTokens: number;
  /**
   * The incoming request's signal. When the student's browser gives up or
   * goes away it aborts, the model call stops and nothing else is sent.
   */
  signal?: AbortSignal;
  /**
   * The time budget for the whole call, fallback included. Defaults to the
   * route's whole budget. A route that calls more than once passes what is
   * left of it.
   */
  timeoutMs?: number;
  /**
   * The primary provider's own limit when a fallback is configured, so that a
   * timeout leaves part of the budget for the fallback. Defaults to two
   * thirds of the budget. Without a fallback the primary keeps all of it.
   */
  primaryTimeoutMs?: number;
  /** The caller's own attempt number, for the usage log. Starts at 1. */
  attempt?: number;
};

/** Sends the call to one provider through its adapter and logs its usage. */
function callProvider(
  { apiKey, model, provider, ...configured }: AiProviderChoice,
  call: ClaudeStructuredCallOptions,
  timeoutMs: number,
): Promise<unknown> {
  const { route, system, repeatedPayload, payload, schema, attempt = 1 } = call;
  const usageLogger = (effort: string) => (usage: AiRequestUsage) =>
    logAiUsage({ event: "ai_call", route, provider, model, effort, attempt, ...usage });

  if (provider === "claude") {
    // Current Claude models cannot turn thinking off, so the lowest effort stands in for "disabled".
    const effort = configured.effort === "disabled" ? "low" : configured.effort;
    return callClaudeMessages({
      apiKey,
      model,
      effort,
      system,
      repeatedPayload,
      payload,
      schema,
      maxTokens: CLAUDE_ROUTE_SETTINGS[route].maxTokens,
      timeoutMs,
      signal: call.signal,
      onUsage: usageLogger(effort),
    });
  }

  const env = loadLensSettings();
  return callOpenRouterChat({
    apiKey,
    model,
    effort: configured.effort,
    system,
    payload: { ...repeatedPayload, ...payload },
    schema,
    maxTokens: call.openRouterMaxTokens,
    timeoutMs,
    signal: call.signal,
    siteUrl: env.OPENROUTER_SITE_URL?.trim() || OPENROUTER_DEFAULT_REFERER,
    appName: env.OPENROUTER_APP_NAME?.trim() || "LoadLens",
    onUsage: usageLogger(configured.effort),
  });
}

/**
 * Whether the provider was too busy to answer. The AI Notice names no other case
 * in which a student's data goes to the fallback.
 */
function isTooBusy(error: unknown) {
  return error instanceof ClaudeServiceError &&
    (error.timedOut || BUSY_STATUSES.includes(error.status ?? 0));
}

export async function callClaudeStructured(
  call: ClaudeStructuredCallOptions,
): Promise<unknown> {
  if (call.signal?.aborted) throw new ClaudeCancelledError();
  // Whole milliseconds only: the SDK rejects any other time limit. With no
  // time left, nothing is sent.
  const timeoutMs = Math.floor(call.timeoutMs ?? AI_REQUEST_BUDGET_MS[call.route]);
  if (timeoutMs < 1) {
    throw new ClaudeServiceError("AI provider request timed out", true, undefined, undefined, true);
  }
  const providers = aiProvidersFor(call.route, loadLensSettings());
  const [primary, fallback] = [providers.at(0), providers.at(1)];
  if (!primary) throw new ClaudeUnavailableError();
  const primaryTimeoutMs = fallback
    ? Math.max(1, Math.min(
        Math.floor(call.primaryTimeoutMs ?? timeoutMs * PRIMARY_SHARE_WITH_FALLBACK),
        timeoutMs,
      ))
    : timeoutMs;
  const startedAt = Date.now();
  try {
    return await callProvider(primary, call, primaryTimeoutMs);
  } catch (primaryError) {
    if (!fallback || !isTooBusy(primaryError)) throw primaryError;
    // Both providers share the caller's one time budget.
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs < MIN_FALLBACK_BUDGET_MS) throw primaryError;
    try {
      return await callProvider(fallback, call, remainingMs);
    } catch (fallbackError) {
      // What the fallback says about the answer itself, such as a refusal, stands.
      if (!(fallbackError instanceof ClaudeServiceError)) throw fallbackError;
      // The caller is told about the primary's failure, so the log is the only
      // place that can tell of a fallback that never answers, such as one with a
      // key that its provider refuses.
      const { providerCode, status, timedOut } = fallbackError;
      console.warn("The AI fallback did not answer either", {
        provider: fallback.provider,
        status,
        providerCode,
        timedOut,
      });
      throw primaryError;
    }
  }
}
