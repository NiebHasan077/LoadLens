import {
  parseExplanationFacts,
  parseExplanationOutput,
  PLAN_EXPLANATION_SCHEMA,
} from "@/lib/loadlens/claude-contracts";
import {
  callClaudeStructured,
  ClaudeServiceError,
  ClaudeUnavailableError,
} from "@/lib/server/anthropic";
import {
  buildPlanEvaluationPrompt,
  PLAN_EVALUATION_SYSTEM_PROMPT,
} from "@/lib/server/plan-evaluation-prompt";

function json(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });
}

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return json({ code: "invalid_input", message: "Plan facts are required." }, 400);
  }

  let facts;
  try {
    facts = parseExplanationFacts(body.facts);
  } catch {
    return json({ code: "invalid_input", message: "Plan facts are invalid." }, 400);
  }

  try {
    const output = await callClaudeStructured({
      route: "explanation",
      system: PLAN_EVALUATION_SYSTEM_PROMPT,
      payload: buildPlanEvaluationPrompt(facts),
      schema: PLAN_EXPLANATION_SCHEMA,
      openRouterMaxTokens: 650,
    });
    return json(parseExplanationOutput(output, facts.feasibility));
  } catch (error) {
    if (error instanceof ClaudeUnavailableError) {
      return json(
        {
          code: "claude_unavailable",
          message: "The AI provider is not configured. The deterministic explanation remains available.",
        },
        503,
      );
    }
    if (error instanceof ClaudeServiceError) {
      console.warn("AI explanation request failed", {
        status: error.status,
        providerCode: error.providerCode,
        message: error.message,
      });
      return json(
        {
          code: "claude_unavailable",
          message: "The AI provider is temporarily unavailable. The deterministic explanation is unchanged.",
          retryable: error.retryable,
        },
        503,
      );
    }
    return json(
      {
        code: "invalid_model_output",
        message: "The AI-generated explanation failed validation. The deterministic explanation is unchanged.",
      },
      502,
    );
  }
}
