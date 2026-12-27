import { formatDuration } from "@/lib/loadlens/calendar-display";
import { waitingMinutes } from "@/lib/loadlens/later-work";
import type {
  Plan,
  PlanningSettings,
} from "@/lib/loadlens/types";
import { verdictInWords } from "./plan-text";

/** Whether the week fits, beside the planner's title. */
export function PlanStatus({ label, note, sentence, state }: ReturnType<typeof verdictInWords>) {
  return (
    <div className={`status-panel ${state ?? ""}`}>
      <div>
        <span className="status-kicker">Weekly feasibility</span>
        <strong>{label}</strong>
      </div>
      <p>{sentence}{note && <small>{note}</small>}</p>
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
