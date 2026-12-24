import { evaluationConsent } from "../evaluations/consent.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";

const baseUrl = process.argv[2] ?? process.env.LOADLENS_EVAL_URL ?? "http://localhost:3001";
const firstIteration = Number(process.argv[3] ?? 1);
const lastIteration = Number(process.argv[4] ?? 25);
const alternativeRequest = Number(process.argv[5] ?? 0);
const runCount = Number(process.argv[6] ?? 1);
const scenario = createDemoScenario();
const input = {
  fixedEvents: scenario.fixedEvents,
  tasks: scenario.tasks,
  availability: scenario.availability,
  settings: scenario.settings,
};
let previousPlanBlocks: Array<{
  taskId: string;
  startAt: string;
  endAt: string;
}> = [];

if (alternativeRequest > 0) {
  const initialResponse = await fetch(`${baseUrl}/api/claude/plan-proposal`, {
    method: "POST",
    headers: { "content-type": "application/json", ...evaluationConsent() },
    body: JSON.stringify({ input, alternativeRequest: 0 }),
  });
  const initialResult = await initialResponse.json() as {
    message?: string;
    plan?: { blocks?: typeof previousPlanBlocks };
  };
  if (!initialResponse.ok || !initialResult.plan?.blocks) {
    throw new Error(
      initialResult.message ?? "Could not generate the initial plan for alternative testing",
    );
  }
  previousPlanBlocks = initialResult.plan.blocks;
}

for (let iteration = firstIteration; iteration <= lastIteration; iteration += 1) {
  for (let run = 1; run <= runCount; run += 1) {
    const startedAt = Date.now();
    try {
      const response = await fetch(`${baseUrl}/api/claude/plan-proposal`, {
        method: "POST",
        headers: { "content-type": "application/json", ...evaluationConsent() },
        body: JSON.stringify({
          input,
          promptIteration: iteration,
          alternativeRequest,
          previousPlanBlocks,
        }),
      });
      const result = await response.json() as {
        code?: string;
        message?: string;
        reason?: string;
        quality?: {
          score: number;
          valid: boolean;
          blockCount: number;
          reserveConsumedMinutes: number;
          softPreferenceViolations: number;
        };
        plan?: { id?: string };
        explanation?: {
          headline: string;
          summary: string;
          whyThisPlan: string[];
          tradeoffs: string[];
        };
        generationAttempts?: number;
      };
      console.log(JSON.stringify({
        iteration,
        run,
        alternativeRequest,
        status: response.status,
        valid: response.ok && result.quality?.valid === true,
        score: result.quality?.score ?? null,
        blockCount: result.quality?.blockCount ?? null,
        reserveConsumedMinutes: result.quality?.reserveConsumedMinutes ?? null,
        softPreferenceViolations: result.quality?.softPreferenceViolations ?? null,
        planId: result.plan?.id ?? null,
        generationAttempts: result.generationAttempts ?? null,
        headline: result.explanation?.headline ?? null,
        whyThisPlan: result.explanation?.whyThisPlan ?? null,
        tradeoffs: result.explanation?.tradeoffs ?? null,
        latencyMs: Date.now() - startedAt,
        error: response.ok
          ? null
          : result.reason ?? result.message ?? result.code ?? "Unknown error",
      }));
    } catch (error) {
      console.log(JSON.stringify({
        iteration,
        run,
        alternativeRequest,
        status: 0,
        valid: false,
        score: null,
        latencyMs: Date.now() - startedAt,
        error: error instanceof Error ? error.message : "Unknown request failure",
      }));
    }
  }
}
