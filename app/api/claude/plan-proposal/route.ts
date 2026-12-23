import {
  CLAUDE_SCHEDULE_SCHEMA,
  prepareClaudeSchedule,
} from "@/lib/loadlens/claude-schedule";
import { AI_REQUEST_BUDGET_MS } from "@/lib/loadlens/ai-time-budgets";
import { isWithinAWeek } from "@/lib/loadlens/planner-week";
import type { SchedulingInput } from "@/lib/loadlens/types";
import {
  callClaudeStructured,
  ClaudeCancelledError,
  ClaudeRefusalError,
  ClaudeServiceError,
  ClaudeTruncatedError,
  ClaudeUnavailableError,
} from "@/lib/server/ai-gateway";
import { admitAiRequest } from "@/lib/server/ai-admission";
import { ownerFromRequest, withOwnerCookie } from "@/lib/server/owner";
import { crossSiteRefusal, readBodyText, REQUEST_BODY_LIMITS } from "@/lib/server/request-guards";
import { incomingRequestSignal } from "@/lib/server/request-signal";
import { generateValidatedSchedule } from "@/lib/server/schedule-attempts";
import {
  buildClaudeSchedulePayload,
  buildClaudeScheduleSystemPrompt,
  FINAL_CLAUDE_SCHEDULE_PROMPT_VERSION,
} from "@/lib/server/claude-schedule-prompt";

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSchedulingInput(value: unknown): SchedulingInput {
  if (
    !isRecord(value) ||
    !Array.isArray(value.fixedEvents) ||
    !Array.isArray(value.tasks) ||
    !Array.isArray(value.availability) ||
    !isRecord(value.settings) ||
    value.fixedEvents.length > 200 ||
    value.tasks.length > 100 ||
    value.availability.length > 200
  ) {
    throw new Error("Scheduling input is incomplete or too large");
  }

  const input = value as SchedulingInput;
  const validPriorities = new Set(["must", "should", "could"]);
  const validPreferences = new Set(["allowed", "preferred"]);
  const validCategories = new Set([
    "class",
    "work",
    "exam",
    "meeting",
    "personal",
    "travel",
  ]);
  const validWorkRhythms = new Set(["early-bird", "flexible", "night-owl"]);
  const hasRequiredStrings = (item: Record<string, unknown>, keys: string[]) =>
    keys.every((key) => typeof item[key] === "string" && item[key].length > 0);

  if (
    !hasRequiredStrings(value.settings, ["timezone", "horizonStartAt", "horizonEndAt"]) ||
    typeof value.settings.capacityReservePercent !== "number" ||
    typeof value.settings.defaultTravelBufferMinutes !== "number" ||
    (value.settings.workRhythm !== undefined &&
      !validWorkRhythms.has(value.settings.workRhythm as string)) ||
    !value.fixedEvents.every(
      (item) =>
        isRecord(item) &&
        hasRequiredStrings(item, ["id", "title", "startAt", "endAt", "category"]) &&
        validCategories.has(item.category as string),
    ) ||
    !value.availability.every(
      (item) =>
        isRecord(item) &&
        hasRequiredStrings(item, ["id", "startAt", "endAt", "preference"]) &&
        validPreferences.has(item.preference as string),
    ) ||
    !value.tasks.every(
      (item) =>
        isRecord(item) &&
        hasRequiredStrings(item, ["id", "title", "earliestStartAt", "deadlineAt", "priority"]) &&
        typeof item.estimatedMinutes === "number" &&
        typeof item.estimateConfirmed === "boolean" &&
        isRecord(item.splitting) &&
        typeof item.splitting.allowed === "boolean" &&
        validPriorities.has(item.priority as string),
    )
  ) {
    throw new Error("Scheduling input contains invalid records");
  }
  if (!isWithinAWeek(input.settings)) {
    throw new Error("Planning horizon is longer than a week");
  }

  input.settings.workRhythm ??= "flexible";

  return input;
}

export async function POST(request: Request) {
  const refused = crossSiteRefusal(request);
  if (refused) return refused;
  const owner = ownerFromRequest(request);
  return withOwnerCookie(await proposePlan(request, owner.ownerId), owner);
}

async function proposePlan(request: Request, ownerId: string): Promise<Response> {
  const raw = await readBodyText(request, REQUEST_BODY_LIMITS.schedule);
  if (raw === null) {
    return json(
      {
        code: "request_too_large",
        message: "This week is too large to plan with AI. The local plan still works.",
      },
      413,
    );
  }
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) throw new Error("Request body must be an object");
    body = parsed;
  } catch {
    return json({ code: "invalid_input", message: "Scheduling input is required." }, 400);
  }

  let input: SchedulingInput;
  let promptIteration = FINAL_CLAUDE_SCHEDULE_PROMPT_VERSION;
  let alternativeRequest = 0;
  let previousPlanBlocks: Array<{
    taskId: string;
    startAt: string;
    endAt: string;
  }> = [];
  try {
    input = parseSchedulingInput(body.input);
    if (body.promptIteration !== undefined) {
      if (
        typeof body.promptIteration !== "number" ||
        !Number.isInteger(body.promptIteration) ||
        body.promptIteration < 1 ||
        body.promptIteration > FINAL_CLAUDE_SCHEDULE_PROMPT_VERSION
      ) {
        throw new Error("Prompt iteration is invalid");
      }
      promptIteration = body.promptIteration;
    }
    if (body.alternativeRequest !== undefined) {
      if (
        typeof body.alternativeRequest !== "number" ||
        !Number.isInteger(body.alternativeRequest) ||
        body.alternativeRequest < 0 ||
        body.alternativeRequest > 20
      ) {
        throw new Error("Alternative request is invalid");
      }
      alternativeRequest = body.alternativeRequest;
    }
    if (body.previousPlanBlocks !== undefined) {
      if (
        !Array.isArray(body.previousPlanBlocks) ||
        body.previousPlanBlocks.length > 100 ||
        !body.previousPlanBlocks.every(
          (item) =>
            isRecord(item) &&
            typeof item.taskId === "string" &&
            item.taskId.length > 0 &&
            item.taskId.length <= 120 &&
            typeof item.startAt === "string" &&
            Number.isFinite(Date.parse(item.startAt)) &&
            typeof item.endAt === "string" &&
            Number.isFinite(Date.parse(item.endAt)),
        )
      ) {
        throw new Error("Previous plan blocks are invalid");
      }
      previousPlanBlocks = body.previousPlanBlocks.map((item) => ({
        taskId: (item as Record<string, unknown>).taskId as string,
        startAt: (item as Record<string, unknown>).startAt as string,
        endAt: (item as Record<string, unknown>).endAt as string,
      }));
    }
  } catch {
    return json({ code: "invalid_input", message: "Scheduling input is invalid." }, 400);
  }

  // The scheduler runs once here. The context and every validation below reuse
  // its baseline plan.
  let prepared;
  try {
    prepared = prepareClaudeSchedule(input, { previousPlanBlocks });
  } catch {
    return json({ code: "invalid_input", message: "Scheduling input cannot be planned." }, 400);
  }
  if (!prepared.feasible) {
    return json(
      {
        code: "infeasible_input",
        message: "Required work does not fully fit within the current deadlines and availability. Adjust a duration, deadline, or fixed commitment, then replan.",
      },
      422,
    );
  }
  const { context } = prepared;

  const refusal = await admitAiRequest(request, ownerId);
  if (refusal) return refusal;

  try {
    // All attempts share the route's one time budget and one cancel signal.
    const signal = incomingRequestSignal(request);
    const generated = await generateValidatedSchedule({
      budgetMs: AI_REQUEST_BUDGET_MS.schedule,
      signal,
      callModel: ({ attempt, timeoutMs, repair }) =>
        callClaudeStructured({
          route: "schedule",
          system: buildClaudeScheduleSystemPrompt(promptIteration),
          payload: buildClaudeSchedulePayload(
            context,
            promptIteration,
            alternativeRequest,
            repair,
          ),
          schema: CLAUDE_SCHEDULE_SCHEMA,
          openRouterMaxTokens: 10_000,
          attempt,
          timeoutMs,
          signal,
        }),
      validate: prepared.validate,
    });
    return json({
      ...generated.value,
      alternativeRequest,
      generationAttempts: generated.attempts,
      promptIteration,
    });
  } catch (error) {
    if (error instanceof ClaudeCancelledError) {
      // The browser gave up or went away. Nobody reads this answer.
      return json({ code: "request_cancelled", message: "The request was cancelled." }, 499);
    }
    if (error instanceof ClaudeUnavailableError) {
      return json(
        {
          code: "claude_unavailable",
          message: "The AI provider is not configured. LoadLens kept the deterministic fallback plan.",
        },
        503,
      );
    }
    if (error instanceof ClaudeServiceError) {
      console.warn("AI schedule request failed", {
        status: error.status,
        providerCode: error.providerCode,
        message: error.message,
      });
      return json(
        {
          code: "claude_unavailable",
          message: "The AI provider is temporarily unavailable. LoadLens kept the deterministic fallback plan.",
          retryable: error.retryable,
        },
        503,
      );
    }
    if (error instanceof ClaudeRefusalError) {
      console.warn("AI schedule request was declined by the provider", {
        category: error.category,
      });
      return json(
        {
          code: "claude_refused",
          message: "The AI provider declined this request. LoadLens kept the deterministic fallback plan.",
          retryable: false,
        },
        502,
      );
    }
    if (error instanceof ClaudeTruncatedError) {
      console.warn("AI schedule answer was cut off at the output limit", { promptIteration });
      return json(
        {
          code: "claude_truncated",
          message: "The AI answer was cut off before it finished. LoadLens kept the deterministic fallback plan.",
          retryable: false,
        },
        502,
      );
    }
    // The validator's reason stays in the server log. It describes the
    // student's week and LoadLens's checks, which the browser has no use for.
    console.warn("AI schedule failed deterministic validation", {
      reason: error instanceof Error ? error.message : "Unknown validation failure",
      promptIteration,
    });
    return json(
      {
        code: "invalid_claude_schedule",
        message: "The AI-generated schedule did not pass deterministic validation. LoadLens kept the deterministic fallback plan.",
      },
      502,
    );
  }
}
