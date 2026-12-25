import { useRef, useState } from "react";
import { aiPlanFailureMessage } from "@/lib/loadlens/ai-plan-request";
import type { PlannedWeek } from "@/lib/loadlens/persistence";
import { planRest, restOfWeek, withStarted } from "@/lib/loadlens/replan";
import type { Plan, SchedulingInput } from "@/lib/loadlens/types";
import { infeasiblePlanMessage, NOTHING_TO_PLAN_MESSAGE, REQUEST_DROPPED_MESSAGE } from "./plan-text";
import { requestAiPlanForWeek } from "./request-ai-plan";

/**
 * The AI plan of a week. `input` and `plan` are the week on screen. `plan`
 * stays there while the AI works, and an AI plan takes its place once it has
 * passed every check. A request that brings none leaves the week as it is, and
 * `notice` says why. `wishes` is what the student would like of the plan.
 */
export function useAiPlan({
  input,
  onPlan,
  plan,
  wishes,
}: {
  input: SchedulingInput;
  onPlan: (plan: Plan) => void;
  plan: Plan;
  wishes: string;
}) {
  const [planSource, setPlanSource] = useState<PlannedWeek["planSource"]>("deterministic");
  const [isWaiting, setIsWaiting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // How many times the student has asked for another plan than the AI's last one.
  const [alternatives, setAlternatives] = useState(0);
  const running = useRef<AbortController | null>(null);

  /**
   * For any plan that comes from elsewhere: the local scheduler, a saved week.
   * A request that is on its way belongs to the plan it began with, so it ends.
   */
  function showPlanFrom(source: PlannedWeek["planSource"], nextNotice?: string) {
    running.current?.abort();
    setPlanSource(source);
    setAlternatives(0);
    setIsWaiting(false);
    setNotice(nextNotice ?? (isWaiting ? REQUEST_DROPPED_MESSAGE : null));
  }

  /**
   * The only place an AI plan request starts. When the plan on screen already
   * came from the AI for the same wishes, the request asks for one that
   * differs from it.
   */
  async function request() {
    // The AI plans only what has not started, and its plan keeps the rest.
    const toPlan = restOfWeek(input, plan, Date.now());
    const local = planRest(toPlan);
    if (local.feasibility === "infeasible") {
      setNotice(infeasiblePlanMessage(local));
      return;
    }
    if (local.blocks.length === toPlan.started.length) {
      setNotice(NOTHING_TO_PLAN_MESSAGE);
      return;
    }
    const inWords = wishes.trim();
    const isAlternative = planSource === "claude" && (plan.wishes?.inWords ?? "") === inWords;
    const attempt = isAlternative ? alternatives + 1 : 0;
    const firstStart = Date.parse(toPlan.input.settings.horizonStartAt);
    const toDifferFrom = isAlternative
      ? plan.blocks.filter((block) => Date.parse(block.startAt) >= firstStart)
      : [];

    const controller = new AbortController();
    running.current = controller;
    setIsWaiting(true);
    setNotice(null);
    try {
      const result = await requestAiPlanForWeek({
        input: toPlan.input,
        alternativeRequest: attempt,
        previousPlanBlocks: toDifferFrom,
        wishes: inWords,
      }, local.inputFingerprint, controller.signal);
      if (controller.signal.aborted) return;
      onPlan(withStarted(toPlan, result.plan));
      setPlanSource("claude");
      setAlternatives(attempt);
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice(aiPlanFailureMessage(error));
    }
    setIsWaiting(false);
  }

  return { isWaiting, notice, planSource, request, showPlanFrom };
}
