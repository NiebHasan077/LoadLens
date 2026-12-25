import {
  CLAUDE_SCHEDULE_SCHEMA,
  prepareClaudeSchedule,
  type ScheduleRequest,
} from "@/lib/loadlens/claude-schedule";
import { AI_REQUEST_BUDGET_MS } from "@/lib/loadlens/ai-time-budgets";
import { isRecord, parsePlanBlock, parseSchedulingInput, parseUnscheduled } from "@/lib/loadlens/planner-items";
import type { SchedulingInput } from "@/lib/loadlens/types";
import { LONGEST_WISHES } from "@/lib/loadlens/wishes";
import { admitAiRequest } from "@/lib/server/ai-admission";
import { aiFailureResponse } from "@/lib/server/ai-failure";
import { callClaudeStructured } from "@/lib/server/ai-gateway";
import {
  buildClaudeSchedulePayload,
  CLAUDE_SCHEDULE_SYSTEM_PROMPT,
} from "@/lib/server/claude-schedule-prompt";
import { jsonResponse } from "@/lib/server/json-response";
import { browserOf, withOwnerCookies } from "@/lib/server/owner";
import { crossSiteRefusal, readBodyText, REQUEST_BODY_LIMITS } from "@/lib/server/request-guards";
import { incomingRequestSignal } from "@/lib/server/request-signal";
import { generateValidatedSchedule } from "@/lib/server/schedule-attempts";

/** The quarter hours of a week. No plan can have more blocks. */
const MOST_BLOCKS = 7 * 24 * 4;

/** The week, with no more items than a planner holds. */
function parseWeek(value: unknown): SchedulingInput {
  const input = parseSchedulingInput(value);
  if (input.fixedEvents.length > 200 || input.tasks.length > 100 || input.availability.length > 200) {
    throw new Error("Scheduling input is too large");
  }
  return input;
}

function parseListOf<Item>(value: unknown, parse: (item: unknown) => Item): Item[] {
  if (!Array.isArray(value) || value.length > MOST_BLOCKS) throw new Error("A part of a plan is invalid");
  return value.map(parse);
}

/** What a page says beside the week. One that was opened before a deploy may say less. */
function parseScheduleRequest(
  { localPlan, previousPlanBlocks = [], started = [], wishes = "" }: Record<string, unknown>,
): ScheduleRequest {
  if (typeof wishes !== "string" || wishes.length > LONGEST_WISHES) throw new Error("Wishes are invalid");
  if (localPlan !== undefined && !isRecord(localPlan)) throw new Error("Local plan is invalid");
  return {
    localPlan: localPlan && {
      blocks: parseListOf(localPlan.blocks, parsePlanBlock),
      unscheduled: parseListOf(localPlan.unscheduled, parseUnscheduled),
    },
    previousPlanBlocks: parseListOf(previousPlanBlocks, parsePlanBlock),
    started: parseListOf(started, parsePlanBlock),
    wishes,
  };
}

function parseAlternativeRequest(value: unknown = 0): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 20) {
    throw new Error("Alternative request is invalid");
  }
  return value;
}

export async function POST(request: Request) {
  const refused = crossSiteRefusal(request);
  if (refused) return refused;
  const browser = browserOf(request);
  return withOwnerCookies(await proposePlan(request, browser.ownerId), browser);
}

async function proposePlan(request: Request, ownerId: string): Promise<Response> {
  const raw = await readBodyText(request, REQUEST_BODY_LIMITS.schedule);
  if (raw === null) {
    return jsonResponse(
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
    return jsonResponse({ code: "invalid_input", message: "Scheduling input is required." }, 400);
  }

  let input: SchedulingInput;
  let asked: ScheduleRequest;
  let alternativeRequest: number;
  try {
    input = parseWeek(body.input);
    asked = parseScheduleRequest(body);
    alternativeRequest = parseAlternativeRequest(body.alternativeRequest);
  } catch {
    return jsonResponse({ code: "invalid_input", message: "Scheduling input is invalid." }, 400);
  }

  // The student's local plan is the baseline, or the scheduler runs once for
  // one here. The context and every validation below reuse it.
  let prepared;
  try {
    prepared = prepareClaudeSchedule(input, asked);
  } catch {
    return jsonResponse({ code: "invalid_input", message: "Scheduling input cannot be planned." }, 400);
  }
  if (!prepared.feasible) {
    return jsonResponse(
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
          system: CLAUDE_SCHEDULE_SYSTEM_PROMPT,
          payload: buildClaudeSchedulePayload(context, alternativeRequest, repair),
          schema: CLAUDE_SCHEDULE_SCHEMA,
          openRouterMaxTokens: 10_000,
          attempt,
          timeoutMs,
          signal,
        }),
      validate: prepared.validate,
    });
    return jsonResponse({ plan: generated.value, generationAttempts: generated.attempts });
  } catch (error) {
    return aiFailureResponse(error, {
      feature: "schedule",
      instead: "Your plan has not changed, and the local scheduler still works.",
    });
  }
}
