import { AI_REQUEST_BUDGET_MS } from "../loadlens/ai-time-budgets.ts";
import {
  ClaudeCancelledError,
  ClaudeServiceError,
  ClaudeUnavailableError,
} from "./ai-errors.ts";
import {
  type AiProvider,
  resolveAiProvider,
  resolveFallbackProvider,
} from "./ai-provider.ts";
import {
  type AiEffortSetting,
  type AiRoute,
  CLAUDE_ROUTE_SETTINGS,
  type ClaudeEffortLevel,
  DEFAULT_CLAUDE_MODEL,
  OPENROUTER_COACH_DEFAULT_EFFORT,
  OPENROUTER_DEFAULT_MODEL,
} from "./ai-route-settings.ts";
import { type AiRequestUsage, logAiUsage } from "./ai-usage-log.ts";
import { callClaudeMessages, CLAUDE_MAX_REQUESTS_PER_CALL } from "./claude-adapter.ts";
import { callOpenRouterChat } from "./openrouter-adapter.ts";

// The one interface the routes call for a structured model answer. It picks
// the provider, sends the request through that provider's adapter, and turns
// to the fallback provider only when the primary was rate limited, overloaded
// or timed out. Everything else the primary says is final: a validation
// failure, a refusal or an answer that stays truncated never goes to the
// other provider.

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

/**
 * Whether the selected provider has a usable key. admitAiRequest asks before
 * it counts a request against the AI request limits: without a provider the
 * model call answers "not configured" and costs nothing, so it is not counted.
 */
export function aiProviderConfigured(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  try {
    resolveAiProvider(env);
    return true;
  } catch (error) {
    if (error instanceof ClaudeUnavailableError) return false;
    throw error;
  }
}

/**
 * The most requests one call can send to model providers: Claude's own
 * ceiling, then one request to the fallback.
 */
export const MAX_PROVIDER_REQUESTS_PER_CALL = CLAUDE_MAX_REQUESTS_PER_CALL + 1;

// With a fallback configured, the primary provider may use this share of the
// time budget. The rest is kept for the fallback.
const PRIMARY_SHARE_WITH_FALLBACK = 2 / 3;

// With less than this left of the caller's time budget, a fallback call
// could not finish, so it is not started.
const MIN_FALLBACK_BUDGET_MS = 1_000;

type JsonSchema = Readonly<Record<string, unknown>>;
export type ClaudeEffort = AiEffortSetting;

export type ClaudeStructuredCallOptions = {
  /** Which route is calling. It selects each provider's settings for the call. */
  route: AiRoute;
  system: string;
  payload: unknown;
  schema: JsonSchema;
  /** Output limit on OpenRouter. Claude takes its limit from the route. */
  openRouterMaxTokens: number;
  /** A model for the primary provider. The fallback always uses its own. */
  model?: string;
  /** An effort for the primary provider. The fallback always uses its own. */
  effort?: ClaudeEffort;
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

const EFFORT_LEVELS = new Set(["disabled", "low", "medium", "high", "xhigh", "max"]);

function validEffort(value: string | undefined): ClaudeEffort {
  return EFFORT_LEVELS.has(value ?? "") ? value as ClaudeEffort : "low";
}

function knownEffort(value: string | undefined): ClaudeEffort | undefined {
  const level = value?.trim().toLowerCase();
  return level && EFFORT_LEVELS.has(level) ? level as ClaudeEffort : undefined;
}

/**
 * The effort Claude is asked for: the call's own, else the setting the route
 * reads (ANTHROPIC_COACH_EFFORT for the Coach, ANTHROPIC_EFFORT for the
 * schedule), else the route's default. A value that is not a known level is
 * skipped, so it can never reach the API. Current Claude models cannot turn
 * thinking off, so the lowest effort stands in for "disabled".
 */
function claudeEffortFor(
  route: AiRoute,
  override: ClaudeEffort | undefined,
): ClaudeEffortLevel {
  const settings = CLAUDE_ROUTE_SETTINGS[route];
  const configured = route === "coach"
    ? process.env.ANTHROPIC_COACH_EFFORT
    : settings.readsEffortSetting
      ? process.env.ANTHROPIC_EFFORT
      : undefined;
  const chosen = knownEffort(override) ?? knownEffort(configured) ?? settings.effort;
  return chosen === "disabled" ? "low" : chosen;
}

/** The effort OpenRouter is asked for: the call's own, else the route's setting. */
function openRouterEffortFor(
  route: AiRoute,
  override: ClaudeEffort | undefined,
): ClaudeEffort {
  const configured = route === "coach"
    ? process.env.OPENROUTER_COACH_EFFORT?.trim() || OPENROUTER_COACH_DEFAULT_EFFORT
    : process.env.OPENROUTER_EFFORT?.trim();
  return validEffort(override ?? configured);
}

/** The model a provider uses for a route when the caller names none. */
function configuredModel(provider: AiProvider, route: AiRoute) {
  const env = process.env;
  if (provider === "claude") {
    const model = route === "coach" ? env.ANTHROPIC_COACH_MODEL : env.ANTHROPIC_MODEL;
    return model?.trim() || DEFAULT_CLAUDE_MODEL;
  }
  const model = route === "coach" ? env.OPENROUTER_COACH_MODEL : env.OPENROUTER_MODEL;
  return model?.trim() || OPENROUTER_DEFAULT_MODEL;
}

type ProviderChoice = { provider: AiProvider; apiKey: string };

/** Sends the call to one provider through its adapter and logs its usage. */
function callProvider(
  { provider, apiKey }: ProviderChoice,
  call: ClaudeStructuredCallOptions,
  timeoutMs: number,
  own: { model?: string; effort?: ClaudeEffort },
): Promise<unknown> {
  const { route, system, payload, schema, attempt = 1 } = call;
  const model = own.model?.trim() || configuredModel(provider, route);
  const usageLogger = (effort: string) => (usage: AiRequestUsage) =>
    logAiUsage({ event: "ai_call", route, provider, model, effort, attempt, ...usage });

  if (provider === "claude") {
    const effort = claudeEffortFor(route, own.effort);
    return callClaudeMessages({
      apiKey,
      model,
      effort,
      system,
      payload,
      schema,
      maxTokens: CLAUDE_ROUTE_SETTINGS[route].maxTokens,
      timeoutMs,
      signal: call.signal,
      onUsage: usageLogger(effort),
    });
  }

  const effort = openRouterEffortFor(route, own.effort);
  return callOpenRouterChat({
    apiKey,
    model,
    effort,
    system,
    payload,
    schema,
    maxTokens: call.openRouterMaxTokens,
    timeoutMs,
    signal: call.signal,
    siteUrl: process.env.OPENROUTER_SITE_URL?.trim() || OPENROUTER_DEFAULT_REFERER,
    appName: process.env.OPENROUTER_APP_NAME?.trim() || "LoadLens",
    onUsage: usageLogger(effort),
  });
}

/** Rate limited, overloaded or timed out: the provider was too busy to answer. */
function isFallbackTrigger(error: unknown) {
  return error instanceof ClaudeServiceError &&
    (error.timedOut || error.status === 429 || error.status === 529);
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
  const primary = resolveAiProvider(process.env);
  const fallback = resolveFallbackProvider(process.env, primary.provider);
  const primaryTimeoutMs = fallback
    ? Math.max(1, Math.min(
        Math.floor(call.primaryTimeoutMs ?? timeoutMs * PRIMARY_SHARE_WITH_FALLBACK),
        timeoutMs,
      ))
    : timeoutMs;
  const startedAt = Date.now();
  try {
    return await callProvider(
      primary,
      call,
      primaryTimeoutMs,
      { model: call.model, effort: call.effort },
    );
  } catch (primaryError) {
    if (!fallback || !isFallbackTrigger(primaryError)) throw primaryError;
    // Both providers share the caller's one time budget.
    const remainingMs = timeoutMs - (Date.now() - startedAt);
    if (remainingMs < MIN_FALLBACK_BUDGET_MS) throw primaryError;
    try {
      return await callProvider(fallback, call, remainingMs, {});
    } catch (fallbackError) {
      // When the fallback could not be reached either, the primary's failure
      // is the one worth reporting. What the fallback said about the answer
      // itself, such as a refusal, stands.
      throw fallbackError instanceof ClaudeServiceError ? primaryError : fallbackError;
    }
  }
}
