import {
  CLAUDE_SCHEDULE_SCHEMA,
  prepareClaudeSchedule,
  type ScheduleRequest,
} from "@/lib/loadlens/claude-schedule";
import { AI_REQUEST_BUDGET_MS } from "@/lib/loadlens/ai-time-budgets";
import { parsePlanBlock, parseUnscheduled } from "@/lib/loadlens/planner-items";
import { isWithinAWeek } from "@/lib/loadlens/planner-week";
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
    input = parseSchedulingInput(body.input);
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
