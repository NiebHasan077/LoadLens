import assert from "node:assert/strict";
import test from "node:test";
import {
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

function countingFetcher(fail: () => boolean = () => false) {
  const bodies: AiPlanRequestBody[] = [];
  const fetchPlan = async (body: AiPlanRequestBody): Promise<AiPlanResponse> => {
    bodies.push(body);
    if (fail()) throw new Error("The AI service is unavailable.");
    return {
      plan: buildPlan(body.input),
      explanation: {
        headline: "A plan",
        summary: "A summary",
        whyThisPlan: [],
        tradeoffs: [],
        nextStep: "Review it",
      },
      quality: { score: 90, valid: true },
      promptIteration: 1,
      alternativeRequest: body.alternativeRequest,
      generationAttempts: 1,
    };
  };
  return { bodies, fetchPlan };
}

test("an unchanged week never calls the model twice", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  const first = await requestAiPlan(input, fingerprint);
  const second = await requestAiPlan(week(), fingerprint);

  assert.equal(bodies.length, 1);
  assert.equal(second, first);
});

test("two presses while the first request is still running share one call", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  const [first, second] = await Promise.all([
    requestAiPlan(input, fingerprint),
    requestAiPlan(input, fingerprint),
  ]);

  assert.equal(bodies.length, 1);
  assert.equal(second, first);
});

test("a changed week calls the model again", async () => {
  const { bodies, fetchPlan } = countingFetcher();
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const changed = { ...input, tasks: input.tasks.slice(1) };

  await requestAiPlan(input, buildPlan(input).inputFingerprint);
  await requestAiPlan(changed, buildPlan(changed).inputFingerprint);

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

  const first = await requestAiPlan(input, fingerprint);
  await requestAiPlan(input, fingerprint, 1, first.plan.blocks);
  await requestAiPlan(input, fingerprint, 1, first.plan.blocks);

  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].alternativeRequest, 1);
  assert.equal(bodies[1].previousPlanBlocks.length, first.plan.blocks.length);
});

test("a failed request is not remembered, so the next press tries again", async () => {
  let failing = true;
  const { bodies, fetchPlan } = countingFetcher(() => failing);
  const requestAiPlan = createAiPlanRequester(fetchPlan);
  const input = week();
  const fingerprint = buildPlan(input).inputFingerprint;

  await assert.rejects(requestAiPlan(input, fingerprint), /unavailable/);
  failing = false;
  const retried = await requestAiPlan(input, fingerprint);

  assert.equal(bodies.length, 2);
  assert.equal(retried.generationAttempts, 1);
});
