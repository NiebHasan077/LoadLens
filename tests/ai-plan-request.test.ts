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
  const { blocks, unscheduled } = buildPlan(input);
  return {
    input,
    started: [],
    localPlan: { blocks, unscheduled },
    alternativeRequest: 0,
    previousPlanBlocks: [],
    wishes: "",
    ...changes,
  };
}

/** Of a request that nobody ends. */
const SIGNAL = new AbortController().signal;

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

  const first = await requestAiPlan(asking(input), SIGNAL);
  const second = await requestAiPlan(asking(week()), SIGNAL);

  assert.equal(bodies.length, 1);
  assert.equal(second, first);
});

test("two presses while the first request is still running share one call", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();

  const [first, second] = await Promise.all([
    requestAiPlan(asking(input), SIGNAL),
    requestAiPlan(asking(input), SIGNAL),
  ]);

  assert.equal(bodies.length, 1);
  assert.equal(second, first);
});

test("a changed week calls the model again", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const changed = { ...input, tasks: input.tasks.slice(1) };

  await requestAiPlan(asking(input), SIGNAL);
  await requestAiPlan(asking(changed), SIGNAL);

  assert.equal(bodies.length, 2);
});

test("the same week with another local plan, or with work that has started, calls the model again", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const { blocks, unscheduled } = buildPlan(input);

  await requestAiPlan(asking(input), SIGNAL);
  await requestAiPlan(asking(input, { localPlan: { blocks: blocks.toReversed(), unscheduled } }), SIGNAL);
  await requestAiPlan(asking(input, { started: blocks.slice(0, 1) }), SIGNAL);

  assert.equal(bodies.length, 3);
});

test("asking for another plan calls the model again and names the plan to differ from", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();

  const first = await requestAiPlan(asking(input), SIGNAL);
  const another = asking(input, { alternativeRequest: 1, previousPlanBlocks: first.plan.blocks });
  await requestAiPlan(another, SIGNAL);
  await requestAiPlan(another, SIGNAL);

  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].alternativeRequest, 1);
  assert.equal(bodies[1].previousPlanBlocks.length, first.plan.blocks.length);
});

test("the same week with other wishes calls the model again, and with the same ones it does not", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();

  for (const wishes of ["", "Keep Friday light", "Keep Friday light", ""]) {
    await requestAiPlan(asking(input, { wishes }), SIGNAL);
  }
  assert.deepEqual(bodies.map(({ wishes }) => wishes), ["", "Keep Friday light"]);
});

test("a failed request is not remembered, so the next press tries again", async () => {
  let failing = true;
  const { bodies, fetchPlan } = countingFetcher(() => failing);
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();

  await assert.rejects(requestAiPlan(asking(input), SIGNAL), /unavailable/);
  failing = false;
  const retried = await requestAiPlan(asking(input), SIGNAL);

  assert.equal(bodies.length, 2);
  assert.equal(retried.generationAttempts, 1);
});

test("a request that was ended is not remembered either", async () => {
  const signals: AbortSignal[] = [];
  const requestAiPlan = createAiPlanRequester((body, signal) => {
    signals.push(signal);
    return new Promise((resolve, reject) => {
      if (signals.length > 1) resolve({ plan: buildPlan(body.input), generationAttempts: 1 });
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  });
  const input = week();
  const controller = new AbortController();
  const ended = requestAiPlan(asking(input), controller.signal);
  controller.abort();
  await assert.rejects(ended, { name: "AbortError" });

  const { generationAttempts } = await requestAiPlan(asking(input), SIGNAL);
  assert.equal(generationAttempts, 1);
  assert.deepEqual(signals, [controller.signal, SIGNAL], "each request ends by its own signal");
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

