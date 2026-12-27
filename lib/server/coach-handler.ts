import {
  buildCourseCoachContext,
  buildWeeklyCoachContext,
  type CoachContext,
} from "../loadlens/coach-context.ts";
import {
  COACH_MODEL_OUTPUT_SCHEMA,
  parseCoachStructuredModelOutput,
} from "../loadlens/coach-contracts.ts";
import { parseCoachRequest } from "../loadlens/coach-request.ts";
import { AI_REQUEST_BUDGET_MS } from "../loadlens/ai-time-budgets.ts";
import { buildCoachResponse } from "../loadlens/coach-response.ts";
import {
  buildCoachPayload,
  COACH_SYSTEM_PROMPT,
} from "./coach-prompt.ts";
import { readBodyText, REQUEST_BODY_LIMITS } from "./request-guards.ts";
import { incomingRequestSignal } from "./request-signal.ts";
import type { ClaudeStructuredCallOptions } from "./structured-provider.ts";

// OpenRouter only. On Claude the Coach's limit comes from ai-route-settings.ts.
export const COACH_MAX_OUTPUT_TOKENS = 800;
export const COACH_REQUEST_TIMEOUT_MS = AI_REQUEST_BUDGET_MS.coach;

export type CoachClaudeCall = (
  options: ClaudeStructuredCallOptions,
) => Promise<unknown>;

type CoachHandlerDependencies = {
  callClaude: CoachClaudeCall;
  /** Checks the AI request limits (see ai-admission.ts); a response means refused. */
  admitAiRequest: () => Promise<Response | null>;
  createId?: (prefix: string) => string;
  now?: () => number;
  warn?: (message: string, details: Record<string, unknown>) => void;
};

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function errorResponse(
  code: string,
  message: string,
  status: number,
  retryable = false,
) {
  return json({ type: "error", code, message, retryable }, status);
}

function errorRecord(error: unknown) {
  return typeof error === "object" && error !== null
    ? error as Record<string, unknown>
    : {};
}

function errorName(error: unknown) {
  return error instanceof Error ? error.name : "UnknownError";
}

function validateSelectedTarget(context: CoachContext, selectedTarget: {
  id: string;
  kind: string;
} | null) {
  if (!selectedTarget) return;
  const matching = context.items.filter((item) =>
    item.id === selectedTarget.id && item.kind === selectedTarget.kind,
  );
  if (matching.length !== 1) throw new Error("Selected target is not in the active planner");
}

export async function handleCoachRequest(
  request: Request,
  dependencies: CoachHandlerDependencies,
) {
  const raw = await readBodyText(
    request,
    REQUEST_BODY_LIMITS.coach,
    "This Coach request is too large. Shorten the conversation or the week, then try again.",
  );
  if (typeof raw !== "string") return raw;

  const now = (dependencies.now ?? Date.now)();
  let parsedRequest;
  let context: CoachContext;
  try {
    if (request.method !== "POST" || !raw) throw new Error("A POST with a body is required");
    parsedRequest = parseCoachRequest(JSON.parse(raw) as unknown);
    context = parsedRequest.planner === "weekly"
      ? buildWeeklyCoachContext(parsedRequest.state, now)
      : buildCourseCoachContext(parsedRequest.state);
    validateSelectedTarget(context, parsedRequest.selectedTarget);
  } catch {
    return errorResponse(
      "invalid_input",
      "The Coach request or active planner context is invalid.",
      400,
    );
  }

  const refusal = await dependencies.admitAiRequest();
  if (refusal) return refusal;

  try {
    const rawOutput = await dependencies.callClaude({
      route: "coach",
      system: COACH_SYSTEM_PROMPT,
      payload: buildCoachPayload(parsedRequest, context),
      schema: COACH_MODEL_OUTPUT_SCHEMA,
      openRouterMaxTokens: COACH_MAX_OUTPUT_TOKENS,
      timeoutMs: COACH_REQUEST_TIMEOUT_MS,
      signal: incomingRequestSignal(request),
    });
    const output = parseCoachStructuredModelOutput(
      rawOutput,
      // The times of a course draft are minutes of the day, in no zone.
      parsedRequest.planner === "weekly" ? parsedRequest.state.settings.timezone : "UTC",
    );
    const result = buildCoachResponse(parsedRequest, context, output, {
      createId: dependencies.createId ?? ((prefix) => `${prefix}-${crypto.randomUUID()}`),
      now,
    });
    if (output.type === "answer" && result.message !== output.message) {
      dependencies.warn?.("LoadLens Coach replaced a sentence of the model", {
        reason: "It has a number or a day that its citations do not show",
      });
    }
    return json(result);
  } catch (error) {
    const record = errorRecord(error);
    if (errorName(error) === "ClaudeCancelledError") {
      // The browser gave up or went away. Nobody reads this answer.
      return errorResponse("request_cancelled", "The request was cancelled.", 499);
    }
    if (errorName(error) === "ClaudeUnavailableError") {
      return errorResponse(
        "claude_unavailable",
        "LoadLens Coach's AI provider is not configured. No calendar changes were made.",
        503,
      );
    }
    if (errorName(error) === "ClaudeServiceError") {
      dependencies.warn?.("LoadLens Coach AI provider request failed", {
        status: record.status,
        providerCode: record.providerCode,
        retryable: record.retryable === true,
      });
      return errorResponse(
        "claude_unavailable",
        "LoadLens Coach is temporarily unavailable. No calendar changes were made.",
        503,
        record.retryable === true,
      );
    }
    if (errorName(error) === "ClaudeRefusalError") {
      // The provider declined the request. The student gets a plain reply
      // instead of an error, and the category goes to the log only.
      dependencies.warn?.("LoadLens Coach request was declined by the AI provider", {
        category: record.category ?? null,
      });
      return json({
        type: "limitation",
        message: "LoadLens Coach can't help with that request. No calendar changes were made.",
      });
    }
    if (errorName(error) === "ClaudeTruncatedError") {
      return errorResponse(
        "model_output_truncated",
        "LoadLens Coach's answer was cut off before it finished. No calendar changes were made.",
        502,
      );
    }
    dependencies.warn?.("LoadLens Coach output failed validation", {
      errorType: errorName(error),
      reason: error instanceof Error ? error.message : "Unknown validation failure",
    });
    return errorResponse(
      "invalid_model_output",
      "LoadLens Coach could not validate that response. No calendar changes were made.",
      502,
    );
  }
}
