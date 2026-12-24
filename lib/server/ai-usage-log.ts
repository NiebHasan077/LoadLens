import { AI_PLAN_TARGET_MS } from "../loadlens/ai-time-budgets.ts";
import type { RejectionReason } from "../loadlens/claude-schedule.ts";
import type { AiProvider } from "./ai-provider.ts";
import type { AiRoute } from "./ai-route-settings.ts";

// One line per request to a model provider, so cost and latency can be read
// from the server log, and one per AI plan that a student asked for. A line
// holds counts, names and timings only. Prompt text, student text, model
// output and keys never go in it.

/** What a single request to a provider reports about itself. */
export type AiRequestUsage = {
  /** 0 for the first request, 1 for the larger one after a truncated answer. */
  retry: number;
  latencyMs: number;
  /** The model that answered. It differs from `model` after a refusal fallback. */
  servedModel: string | null;
  /**
   * Claude: only the uncached tokens after the last cache marker, so the whole
   * prompt is inputTokens + cacheWriteInputTokens + cachedInputTokens.
   * OpenRouter: every prompt token, cached ones included.
   */
  inputTokens: number | null;
  outputTokens: number | null;
  /** Input tokens read from the provider's prompt cache. */
  cachedInputTokens: number | null;
  /** Input tokens written to Claude's prompt cache, billed at 1.25 times. OpenRouter reports none. */
  cacheWriteInputTokens: number | null;
  stopReason: string | null;
  /** HTTP status, when the provider answered with an error. */
  status: number | null;
  /** The error class, when no readable reply arrived. */
  error: string | null;
};

export type AiUsageRecord = AiRequestUsage & {
  event: "ai_call";
  route: AiRoute;
  provider: AiProvider;
  /** The model that was asked for. */
  model: string;
  effort: string;
  /** The route's own attempt number, such as a pass of the schedule repair loop. */
  attempt: number;
};

/** A request that has reported nothing yet. */
export function emptyRequestUsage(retry = 0): AiRequestUsage {
  return {
    retry,
    latencyMs: 0,
    servedModel: null,
    inputTokens: null,
    outputTokens: null,
    cachedInputTokens: null,
    cacheWriteInputTokens: null,
    stopReason: null,
    status: null,
    error: null,
  };
}

/** A token count from a provider reply, or null when the reply has none. */
export function tokenCount(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : null;
}

// Model ids and stop reasons are plain identifiers. Anything else in those
// fields, such as a sentence from a misbehaving proxy, is left out of the log.
const REPLY_NAME_PATTERN = /^[\w.:/@~-]{1,200}$/;

/** A model id or stop reason from a provider reply, or null when it is not one. */
export function replyName(value: unknown): string | null {
  return typeof value === "string" && REPLY_NAME_PATTERN.test(value) ? value : null;
}

/** What became of an AI plan that a student asked for, with every attempt at it. */
export type AiPlanRecord = {
  outcome: "ready" | "failed" | "cancelled";
  /** From the first request to a model until the plan was ready, or until there was none to wait for. */
  durationMs: number;
  attempts: number;
  /** Why each plan that did not pass validation was turned down, in order. */
  rejections: Array<RejectionReason | "unknown">;
};

/** Writes the line. A broken log must never fail the request it describes. */
function writeLine(record: object) {
  try {
    console.log(JSON.stringify(record));
  } catch {
    // Nothing to do: the call's own result matters more than its log line.
  }
}

export function logAiUsage(record: AiUsageRecord) {
  writeLine(record);
}

export function logAiPlan(record: AiPlanRecord) {
  const isOnTarget = record.outcome === "ready" && record.durationMs <= AI_PLAN_TARGET_MS;
  writeLine({ event: "ai_plan", ...record, isOnTarget });
}
