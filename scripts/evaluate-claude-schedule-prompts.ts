import { evaluationConsent } from "../evaluations/consent.ts";
import type { AiPlanResponse } from "../lib/loadlens/ai-plan-request.ts";
import { AI_PLAN_TARGET_MS } from "../lib/loadlens/ai-time-budgets.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { comparePlans } from "../lib/loadlens/plan-comparison.ts";

// Asks a running LoadLens for AI plans of the demo week and prints one line for
// each. Every run is paid for: see rule 3 in CLAUDE.md.
//
//   node --experimental-strip-types scripts/evaluate-claude-schedule-prompts.ts [url] [runs] [alternatives] [wishes]
//
// With alternatives, each run also asks for that many other plans in a row. The
// wishes are what a student would write, such as "Keep Friday light".

const baseUrl = process.argv[2] ?? process.env.LOADLENS_EVAL_URL ?? "http://localhost:3001";
const runCount = Number(process.argv[3] ?? 1);
const alternativeCount = Number(process.argv[4] ?? 0);
const wishes = process.argv[5] ?? "";
const { availability, fixedEvents, settings, tasks } = createDemoScenario();
const input = { availability, fixedEvents, settings, tasks };

async function askForPlan(alternativeRequest: number, previousPlanBlocks: AiPlanResponse["plan"]["blocks"]) {
  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/api/claude/plan-proposal`, {
    method: "POST",
    headers: { "content-type": "application/json", ...evaluationConsent() },
    body: JSON.stringify({ input, alternativeRequest, previousPlanBlocks, wishes }),
  });
  const result = await response.json() as AiPlanResponse & { code?: string };
  const latencyMs = Date.now() - startedAt;
  return { latencyMs, plan: response.ok ? result.plan : null, result, status: response.status };
}

for (let run = 1; run <= runCount; run += 1) {
  let previousPlanBlocks: AiPlanResponse["plan"]["blocks"] = [];
  for (let alternativeRequest = 0; alternativeRequest <= alternativeCount; alternativeRequest += 1) {
    const { latencyMs, plan, result, status } = await askForPlan(alternativeRequest, previousPlanBlocks);
    const comparison = plan && comparePlans(input, plan);
    console.log(JSON.stringify({
      run,
      alternativeRequest,
      status,
      code: result.code ?? null,
      latencyMs,
      isOnTarget: plan !== null && latencyMs <= AI_PLAN_TARGET_MS,
      generationAttempts: result.generationAttempts ?? null,
      movedBlocks: comparison && comparison.moves.length,
      wishes: comparison && comparison.wishes,
      wishesNotPlannable: plan && plan.wishes?.read.filter(({ kind }) => kind === "other").length,
      blocks: plan && plan.blocks.length,
      blocksOutsidePreferredHours: plan && plan.metrics.softPreferenceViolations,
      minutesOnBusiestDay: plan && plan.metrics.peakDailyFlexibleMinutes,
      dailySpreadMinutes: plan && plan.metrics.dailyFlexibleLoadSpreadMinutes,
    }));
    if (!plan) break;
    previousPlanBlocks = plan.blocks;
  }
}
