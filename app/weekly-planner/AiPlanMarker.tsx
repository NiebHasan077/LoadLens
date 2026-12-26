import type { PlanComparison } from "@/lib/loadlens/plan-comparison";
import type { Plan } from "@/lib/loadlens/types";
import { movesSummary, wishesSummary } from "./plan-text";
import { COMPARISON_ID } from "./PlanReviewCard";

/**
 * Above the calendar: whether the AI planned what it shows, whether an AI plan
 * is on its way, and what came of the last request. `comparison` is null for a
 * local plan, about which there is nothing to say here.
 */
export function AiPlanMarker({
  comparison,
  isWaiting,
  notice,
  onUseLocalPlan,
  plan,
  wishes,
}: {
  comparison: PlanComparison | null;
  isWaiting: boolean;
  notice: string | null;
  onUseLocalPlan: () => void;
  plan: Plan;
  wishes: string;
}) {
  const hasContent = comparison !== null || isWaiting || notice !== null;
  return (
    <div className={hasContent ? "ai-plan-marker" : undefined} data-testid="ai-plan-marker">
      {/* Always there, because a screen reader announces only what changes inside a status. */}
      <div role="status">
        {isWaiting && (
          <p className="ai-plan-waiting">
            {comparison ? "Another" : "An"} AI plan is on its way. The plan below stays until it is ready, which can take up to two minutes.
          </p>
        )}
        {notice && <p>{notice}</p>}
        {comparison && (
          <p>
            <strong>This is the AI plan.</strong> {movesSummary(comparison, plan)} {wishesSummary(comparison, plan, wishes)}
          </p>
        )}
      </div>
      {comparison && comparison.moves.length > 0 && (
        <div className="ai-plan-actions">
          <a href={`#${COMPARISON_ID}`}>See what moved</a>
          <button className="ghost-button" onClick={onUseLocalPlan} type="button">Use the local plan</button>
        </div>
      )}
    </div>
  );
}
