import type {
  Plan,
  PlanningSettings,
} from "@/lib/loadlens/types";
import { formatDuration } from "./calendar";
import { planSummary, statusLabel } from "./plan-text";

/** Whether the week fits, in a word and a sentence, beside the planner's title. */
export function PlanStatus({ plan }: { plan: Plan }) {
  return (
    <div className={`status-panel ${plan.feasibility}`}>
      <div>
        <span className="status-kicker">Weekly feasibility</span>
        <strong>{statusLabel(plan)}</strong>
      </div>
      <p>{planSummary(plan)}</p>
    </div>
  );
}

/** The plan's headline numbers above the week grid. */
export function PlanMetrics({ plan, settings }: { plan: Plan; settings: PlanningSettings }) {
  return (
    <section className="metric-grid" aria-label="Planning metrics">
      <article>
        <span>Flexible work placed</span>
        <strong>{formatDuration(plan.metrics.scheduledMinutes)}</strong>
        <small>Across confirmed tasks</small>
      </article>
      <article>
        <span>Weekly breathing room</span>
        <strong>{formatDuration(plan.metrics.reservedMinutes)}</strong>
        <small>{settings.capacityReservePercent}% intentionally left open for delays</small>
      </article>
      <article>
        <span>Must-do unscheduled</span>
        <strong>{formatDuration(plan.metrics.unscheduledMustMinutes)}</strong>
        <small>{plan.metrics.unscheduledMustMinutes ? "Needs a tradeoff" : "Nothing hidden"}</small>
      </article>
      <article>
        <span>Workload balance gap</span>
        <strong>{formatDuration(plan.metrics.dailyFlexibleLoadSpreadMinutes)}</strong>
        <small>Between the heaviest and lightest planned days · peak {formatDuration(plan.metrics.peakDailyFlexibleMinutes)}</small>
      </article>
    </section>
  );
}
