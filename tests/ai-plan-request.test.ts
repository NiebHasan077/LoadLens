import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_PLAN_FAILED_MESSAGE,
  AiPlanRequestError,
  aiPlanFailureMessage,
  createAiPlanRequester,
  type AiPlanRequestBody,
  type AiPlanResponse,
} from "../lib/loadlens/ai-plan-request.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { SchedulingInput } from "../lib/loadlens/types.ts";

function week(): SchedulingInput {
  const scenario = createDemoScenario();
  return {
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  };
}

/** The body of a first request for the week, unless a test asks for something else. */
function asking(input: SchedulingInput, changes: Partial<AiPlanRequestBody> = {}): AiPlanRequestBody {
  return { input, alternativeRequest: 0, previousPlanBlocks: [], wishes: "", ...changes };
}

function countingFetcher(fail: () => boolean = () => false) {
  const bodies: AiPlanRequestBody[] = [];
  const fetchPlan = async (body: AiPlanRequestBody): Promise<AiPlanResponse> => {
    bodies.push(body);
    if (fail()) throw new Error("The AI service is unavailable.");
    return { plan: buildPlan(body.input), generationAttempts: 1 };
  };
  return { bodies, fetchPlan };
}

test("an unchanged week never calls the model twice", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  const first = await requestAiPlan(asking(input), fingerprint);
  const second = await requestAiPlan(asking(week()), fingerprint);

  assert.equal(bodies.length, 1);
  assert.equal(second, first);
});

test("two presses while the first request is still running share one call", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  const [first, second] = await Promise.all([
    requestAiPlan(asking(input), fingerprint),
    requestAiPlan(asking(input), fingerprint),
  ]);

  assert.equal(bodies.length, 1);
  assert.equal(second, first);
});

test("a changed week calls the model again", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const changed = { ...input, tasks: input.tasks.slice(1) };

  await requestAiPlan(asking(input), buildPlan(input).inputFingerprint);
  await requestAiPlan(asking(changed), buildPlan(changed).inputFingerprint);

  assert.equal(bodies.length, 2);
  assert.notEqual(
    buildPlan(input).inputFingerprint,
    buildPlan(changed).inputFingerprint,
  );
});

test("asking for another plan calls the model again and names the plan to differ from", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  const first = await requestAiPlan(asking(input), fingerprint);
  const another = asking(input, { alternativeRequest: 1, previousPlanBlocks: first.plan.blocks });
  await requestAiPlan(another, fingerprint);
  await requestAiPlan(another, fingerprint);

  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].alternativeRequest, 1);
  assert.equal(bodies[1].previousPlanBlocks.length, first.plan.blocks.length);
});

test("the same week with other wishes calls the model again, and with the same ones it does not", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  for (const wishes of ["", "Keep Friday light", "Keep Friday light", ""]) {
    await requestAiPlan(asking(input, { wishes }), fingerprint);
  }
  assert.deepEqual(bodies.map(({ wishes }) => wishes), ["", "Keep Friday light"]);
});

test("a failed request is not remembered, so the next press tries again", async () => {
  let failing = true;
  const { bodies, fetchPlan } = countingFetcher(() => failing);
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  await assert.rejects(requestAiPlan(asking(input), fingerprint), /unavailable/);
  failing = false;
  const retried = await requestAiPlan(asking(input), fingerprint);

  assert.equal(bodies.length, 2);
  assert.equal(retried.generationAttempts, 1);
});

test("past the daily AI allowance the plan view shows the server's message", () => {
  const message = "Today's AI allowance for this browser is used up.";
  assert.equal(aiPlanFailureMessage(new AiPlanRequestError(message, "daily_ai_limit")), message);
});

test("when the rate limit refuses the request the plan view shows the server's message", () => {
  const message = "Too many AI requests came from this network just now.";
  assert.equal(aiPlanFailureMessage(new AiPlanRequestError(message, "rate_limited")), message);
});

test("when the whole app's daily budget is used the plan view shows the server's message", () => {
  const message = "LoadLens has used today's AI requests for everyone.";
  assert.equal(aiPlanFailureMessage(new AiPlanRequestError(message, "app_daily_ai_limit")), message);
});

test("when the address's daily cap refuses the request the plan view shows the server's message", () => {
  const message = "Today's AI requests for this network are used up.";
  assert.equal(aiPlanFailureMessage(new AiPlanRequestError(message, "address_daily_ai_limit")), message);
});

test("any other failure of an AI plan request shows the usual message", () => {
  for (const error of [
    new AiPlanRequestError("The AI provider is temporarily unavailable.", "claude_unavailable"),
    new AiPlanRequestError("Something else", null),
    new Error("Network down"),
    "not an error",
  ]) {
    assert.equal(aiPlanFailureMessage(error), AI_PLAN_FAILED_MESSAGE);
  }
  assert.match(AI_PLAN_FAILED_MESSAGE, /try again/);
});

