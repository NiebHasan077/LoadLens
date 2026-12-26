import { useRef, useState } from "react";
import { aiPlanFailureMessage } from "@/lib/loadlens/ai-plan-request";
import { browserWaitMs } from "@/lib/loadlens/ai-time-budgets";
import type { PlannedWeek } from "@/lib/loadlens/persistence";
import {
  blocksAhead,
  haveSameStart,
  localPlanFor,
  planAsOf,
  restOfWeek,
  withStarted,
} from "@/lib/loadlens/replan";
import type { Plan, SchedulingInput } from "@/lib/loadlens/types";
import {
  AI_PLAN_TOO_LATE_MESSAGE,
  infeasiblePlanMessage,
  NOTHING_TO_PLAN_MESSAGE,
  REQUEST_DROPPED_MESSAGE,
} from "./plan-text";
import { requestAiPlanForWeek } from "./request-ai-plan";

/** Where the plan on screen comes from and, for an AI plan, the local plan that it took the place of. */
export type PlanOrigin = Pick<PlannedWeek, "localPlan" | "planSource">;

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
  const [{ localPlan, planSource }, setOrigin] = useState<PlanOrigin>({ planSource: "deterministic" });
  const [isWaiting, setIsWaiting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // How many times the student has asked for another plan than the AI's last one.
  const [alternatives, setAlternatives] = useState(0);
  const running = useRef<AbortController | null>(null);

  /**
   * For any plan that comes from elsewhere: the local scheduler, a saved week.
   * A request that is on its way belongs to the plan it began with, so it ends.
   */
  function showPlanFrom(origin: PlanOrigin, nextNotice?: string) {
    running.current?.abort();
    setOrigin({ localPlan: origin.localPlan, planSource: origin.planSource });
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
    // The AI plans what is left once its answer is here, so work that begins
    // while it plans stays where it is, as what has started does.
    const answerBy = Date.now() + browserWaitMs("schedule");
    const rest = restOfWeek(input, plan, answerBy);
    const local = localPlanFor(input, plan, planSource === "claude" ? localPlan : plan, answerBy);
    const localNow = planAsOf(input, local, answerBy);
    if (localNow.feasibility === "infeasible") {
      setNotice(infeasiblePlanMessage(localNow));
      return;
    }
    const localBlocks = blocksAhead(rest, local);
    if (localBlocks.length === 0) {
      setNotice(NOTHING_TO_PLAN_MESSAGE);
      return;
    }
    const inWords = wishes.trim();
    const isAlternative = planSource === "claude" && (plan.wishes?.inWords ?? "") === inWords;
    const attempt = isAlternative ? alternatives + 1 : 0;

    const controller = new AbortController();
    running.current = controller;
    setIsWaiting(true);
    setNotice(null);
    try {
      const result = await requestAiPlanForWeek({
        input: rest.input,
        started: rest.started,
        localPlan: { blocks: localBlocks, unscheduled: local.unscheduled },
        alternativeRequest: attempt,
        previousPlanBlocks: isAlternative ? blocksAhead(rest, plan) : [],
        wishes: inWords,
      }, controller.signal);
      if (controller.signal.aborted) return;
      const aiPlan = withStarted(rest, result.plan);
      // A computer that slept may get the answer long after it was due.
      if (haveSameStart(input, plan, aiPlan, Date.now())) {
        onPlan(aiPlan);
        setOrigin({ localPlan: local, planSource: "claude" });
        setAlternatives(attempt);
      } else {
        setNotice(AI_PLAN_TOO_LATE_MESSAGE);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setNotice(aiPlanFailureMessage(error));
    }
    setIsWaiting(false);
  }

  return { isWaiting, localPlan, notice, planSource, request, showPlanFrom };
}
