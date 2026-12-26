import type { ClaudeScheduleNarrative } from "@/lib/loadlens/claude-schedule";
import type { Plan } from "@/lib/loadlens/types";
import { planSummary, statusLabel, loadBalanceSummary } from "./plan-text";

export type AiPlanState = "idle" | "loading" | "ready" | "failed";

export function ClaudeScheduleCard({
  generationAttempts,
  plan,
  explanation,
  message,
  qualityScore,
  state,
}: {
  generationAttempts: number | null;
  plan: Plan;
  explanation: ClaudeScheduleNarrative | null;
  message: string;
  qualityScore: number | null;
  state: AiPlanState;
}) {
  return (
    <section className="rail-card explanation-card" data-testid="claude-schedule-card">
      <div className="claude-card-heading">
        <span className="section-kicker">
          {state === "ready"
            ? "AI-generated · constraints validated"
            : state === "loading"
              ? "Preparing AI proposal"
              : "Local scheduler · constraints validated"}
        </span>
        {qualityScore !== null && <span className="quality-score">Quality {qualityScore}</span>}
      </div>
      <h2>How does this plan fit your week?</h2>
      <p className="deterministic-summary">{planSummary(plan)}</p>
      <p className="deterministic-summary"><b>Load balance:</b> {loadBalanceSummary(plan)}</p>
      {explanation && state !== "loading" ? (
        <div className="claude-explanation">
          <span className={`explanation-verdict ${plan.feasibility}`}>
            {statusLabel(plan)}
          </span>
          <strong>{explanation.headline}</strong>
          <p>{explanation.summary}</p>
          <h3>Plan checks</h3>
          <ul>{explanation.whyThisPlan.map((item) => <li key={item}>{item}</li>)}</ul>
          {explanation.tradeoffs.length > 0 && (
            <>
              <h3>Tradeoffs</h3>
              <ul>{explanation.tradeoffs.map((item) => <li key={item}>{item}</li>)}</ul>
            </>
          )}
          <p><b>Consider:</b> {explanation.nextStep}</p>
        </div>
      ) : state === "loading" ? (
        <div className="claude-loading" role="status">
          <i aria-hidden="true" />
          <p>The AI service is generating the schedule and its plan review. LoadLens will show it only after every block passes validation.</p>
        </div>
      ) : (
        <p className={`inline-message ${state === "failed" || plan.feasibility === "infeasible" ? "error" : "local"}`} role="status">{message}</p>
      )}
      <small>
        {state === "ready" && generationAttempts
          ? `The AI generated every placement. LoadLens validated the complete result${generationAttempts > 1 ? " after one guided repair" : " on the first pass"}.`
          : state === "loading"
            ? "The AI service receives confirmed tasks and derived free windows. LoadLens validates every returned placement before display."
            : "The local scheduler works without an AI call and validates deadlines, availability, non-overlap, daily limits, and workload balance."}
      </small>
    </section>
  );
}
