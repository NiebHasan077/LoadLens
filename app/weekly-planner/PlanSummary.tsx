import { waitingMinutes } from "@/lib/loadlens/later-work";
import type {
  Plan,
  PlanningSettings,
} from "@/lib/loadlens/types";
import { formatDuration } from "./calendar";
import { planSummary, statusLabel } from "./plan-text";

/** Whether the week fits, in a word and a sentence, beside the planner's title. An empty week always would. */
export function PlanStatus({ isEmpty, plan }: { isEmpty: boolean; plan: Plan }) {
  return (
    <div className={`status-panel ${isEmpty ? "" : plan.feasibility}`}>
      <div>
        <span className="status-kicker">Weekly feasibility</span>
        <strong>{isEmpty ? "Not known yet" : statusLabel(plan)}</strong>
      </div>
      <p>
        {isEmpty
          ? "LoadLens says here whether your week is doable, once it knows what you have to do."
          : planSummary(plan)}
      </p>
    </div>
  );
}

/**
 * The plan's headline numbers above the week grid. In a week under way they
 * cover what is still ahead, and the notes under them say so.
 */
export function PlanMetrics({
  isUnderWay,
  plan,
  settings,
}: {
  isUnderWay: boolean;
  plan: Plan;
  settings: PlanningSettings;
}) {
  const waiting = waitingMinutes(plan);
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
        <small>
          {isUnderWay
            ? `${settings.capacityReservePercent}% of the time still ahead, left open for delays`
            : `${settings.capacityReservePercent}% intentionally left open for delays`}
        </small>
      </article>
      <article>
        <span>Must-do unscheduled</span>
        <strong>{formatDuration(plan.metrics.unscheduledMustMinutes)}</strong>
        <small>
          {plan.metrics.unscheduledMustMinutes
            ? "Needs a tradeoff"
            : waiting > 0 ? `${formatDuration(waiting)} can wait until the week after` : "Nothing hidden"}
        </small>
      </article>
      <article>
        <span>Workload balance gap</span>
        <strong>{formatDuration(plan.metrics.dailyFlexibleLoadSpreadMinutes)}</strong>
        <small>
          Between the heaviest and lightest {isUnderWay ? "days from today on" : "planned days"} · peak {formatDuration(plan.metrics.peakDailyFlexibleMinutes)}
        </small>
      </article>
    </section>
  );
}
