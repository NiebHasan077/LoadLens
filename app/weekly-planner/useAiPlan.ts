import { useEffect, useState } from "react";
import { aiPlanFailureMessage } from "@/lib/loadlens/ai-plan-request";
import type { WeeklyPlannerSnapshot } from "@/lib/loadlens/persistence";
import { planRest, restOfWeek, withStarted } from "@/lib/loadlens/replan";
import type { Plan, SchedulingInput } from "@/lib/loadlens/types";
import type { AiPlanState } from "./ClaudeScheduleCard";
import { LOCAL_PLAN_MESSAGE, NOTHING_TO_PLAN_MESSAGE } from "./plan-text";
import { requestAiPlanForWeek } from "./request-ai-plan";

/** Where the plan on screen came from and, for an AI plan, its review. It is saved with the plan. */
type PlanReview = Pick<
  WeeklyPlannerSnapshot,
  "claudeExplanation" | "claudeGenerationAttempts" | "claudeQualityScore" | "planSource"
>;

const LOCAL_PLAN: PlanReview = {
  claudeExplanation: null,
  claudeGenerationAttempts: null,
  claudeQualityScore: null,
  planSource: "deterministic",
};

/** What a different AI plan has to differ from, and how often one was asked for. */
const NO_ALTERNATIVE: { attempt: number; referenceBlocks: Plan["blocks"] } = {
  attempt: 0,
  referenceBlocks: [],
};

/**
 * The AI plan of a week: asking for one, what the student reads meanwhile, and
 * the review that comes with it. `input` and `plan` are the week on screen, and
 * an AI plan takes the place of `plan` once it has passed validation.
 */
export function useAiPlan({
  input,
  onPlan,
  plan,
}: {
  input: SchedulingInput;
  onPlan: (plan: Plan) => void;
  plan: Plan;
}) {
  const [review, setReview] = useState(LOCAL_PLAN);
  const [state, setState] = useState<AiPlanState>("idle");
  const [message, setMessage] = useState(LOCAL_PLAN_MESSAGE);
  const [isRequested, setIsRequested] = useState(false);
  const [alternative, setAlternative] = useState(NO_ALTERNATIVE);

  /** A request, and what another one should differ from, belong to the plan they began with. */
  function dropRequest() {
    setAlternative(NO_ALTERNATIVE);
    setIsRequested(false);
  }

  /** For a new plan from the local scheduler. */
  function showLocalPlan(localMessage: string) {
    setReview(LOCAL_PLAN);
    setState("idle");
    setMessage(localMessage);
    dropRequest();
  }

  /** For the plan of a saved week, with the review that was saved with it. */
  function showSavedPlan(saved: WeeklyPlannerSnapshot) {
    if (saved.plan.feasibility === "infeasible") {
      showLocalPlan(LOCAL_PLAN_MESSAGE);
      return;
    }
    const { claudeExplanation, claudeGenerationAttempts, claudeQualityScore, planSource } = saved;
    const isAiPlan = planSource === "claude" && claudeExplanation !== null;
    setReview({ claudeExplanation, claudeGenerationAttempts, claudeQualityScore, planSource });
    setState(isAiPlan ? "ready" : "idle");
    setMessage(isAiPlan ? "" : LOCAL_PLAN_MESSAGE);
    dropRequest();
  }

  useEffect(() => {
    if (!isRequested) return;
    let cancelled = false;
    // The AI plans only what has not started, and its plan keeps the rest.
    const toPlan = restOfWeek(input, plan, Date.now());
    const fallback = planRest(toPlan);

    function showFallback(nextState: AiPlanState, nextMessage: string) {
      if (cancelled) return;
      onPlan(fallback);
      setReview(LOCAL_PLAN);
      setState(nextState);
      setMessage(nextMessage);
      setIsRequested(false);
    }

    const isInfeasible = fallback.feasibility === "infeasible";
    if (isInfeasible || fallback.blocks.length === toPlan.started.length) {
      Promise.resolve().then(() =>
        showFallback("idle", isInfeasible ? LOCAL_PLAN_MESSAGE : NOTHING_TO_PLAN_MESSAGE));
    } else {
      const firstStart = Date.parse(toPlan.input.settings.horizonStartAt);
      requestAiPlanForWeek(
        toPlan.input,
        fallback.inputFingerprint,
        alternative.attempt,
        alternative.referenceBlocks.filter((block) => Date.parse(block.startAt) >= firstStart),
      )
        .then((result) => {
          if (cancelled) return;
          onPlan(withStarted(toPlan, result.plan));
          setReview({
            claudeExplanation: result.explanation,
            claudeGenerationAttempts: result.generationAttempts,
            claudeQualityScore: result.quality.score,
            planSource: "claude",
          });
          setState("ready");
          setIsRequested(false);
        })
        .catch((error: unknown) => showFallback("failed", aiPlanFailureMessage(error)));
    }

    return () => {
      cancelled = true;
    };
  }, [alternative, input, isRequested, onPlan, plan]);

  // The only place an AI plan request starts. When the plan on screen already
  // came from the AI, the request asks for one that differs from it.
  // The review of an AI plan stays in state while a different one is prepared,
  // so a snapshot saved meanwhile still describes the plan it holds.
  function request() {
    setState("loading");
    setMessage("");
    if (review.planSource === "claude") {
      setAlternative(({ attempt }) => ({ attempt: attempt + 1, referenceBlocks: plan.blocks }));
    }
    setIsRequested(true);
  }

  return { message, request, review, showLocalPlan, showSavedPlan, state };
}
