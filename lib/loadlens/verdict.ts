import type { WeeklyCoachState } from "./coach-context.ts";
import { deadlinesLeftOut } from "./later-work.ts";
import { isRoutineEvent } from "./routines.ts";
import type { FeasibilityState, Plan } from "./types.ts";

/** What LoadLens says of a week: whether its work fits, and how far that is known. */
export type Verdict = FeasibilityState | "feasible-so-far" | "not-known-yet";

/**
 * The verdict on a week from `from` on. Its plan leaves out the deadlines without an
 * estimate. So where it holds no work the answer is not known yet, and where it does,
 * a week that fits does so only so far. What does not fit is known all the same.
 */
export function verdictOf(
  { fixedEvents, settings, tasks, waitingDeadlines = [] }: Omit<WeeklyCoachState, "availability" | "plan">,
  { feasibility }: Pick<Plan, "feasibility">,
  from: string,
): Verdict {
  if (feasibility !== "feasible") return feasibility;
  const isAllCounted = deadlinesLeftOut(waitingDeadlines, settings, from) === 0;
  if (tasks.length > 0) return isAllCounted ? "feasible" : "feasible-so-far";
  const hasOwnEvents = fixedEvents.some((event) => !isRoutineEvent(event));
  return hasOwnEvents && isAllCounted ? "feasible" : "not-known-yet";
}
