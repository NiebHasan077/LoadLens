import type { ImportedDeadline } from "./later-work.ts";
import type { FlexibleTask, PlanningSettings } from "./types.ts";

/** Work of this length and more can be done in several blocks. */
const SPLIT_FROM_MINUTES = 120;

/** The task that a deadline becomes once the student has said how long its work takes. */
export function taskWithEstimate(
  { deadlineAt, id, source, title }: ImportedDeadline,
  { estimatedMinutes, priority }: Pick<FlexibleTask, "estimatedMinutes" | "priority">,
  { horizonStartAt }: Pick<PlanningSettings, "horizonStartAt">,
): FlexibleTask {
  return {
    id,
    title,
    earliestStartAt: horizonStartAt,
    deadlineAt,
    estimatedMinutes,
    priority,
    splitting: estimatedMinutes >= SPLIT_FROM_MINUTES
      ? { allowed: true, minimumBlockMinutes: 60 }
      : { allowed: false },
    preferredLocation: "home",
    source,
    estimateConfirmed: true,
  };
}
