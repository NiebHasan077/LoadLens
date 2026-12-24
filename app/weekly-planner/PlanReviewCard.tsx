import type { PlanComparison } from "@/lib/loadlens/plan-comparison";
import type { Plan, WorkRhythm } from "@/lib/loadlens/types";
import { formatDuration } from "./calendar";
import {
  comparisonRows,
  engineLabel,
  infeasiblePlanMessage,
  loadBalanceSummary,
  LOCAL_PLAN_MESSAGE,
  moveReasons,
  movesSummary,
  moveTimes,
  planSummary,
  REST_PLAN_MESSAGE,
  unplannedWishes,
} from "./plan-text";

/** Where the marker above the calendar links to. */
export const COMPARISON_ID = "plan-comparison";

/** More moves than this, and the rest is folded away. */
const MOVES_AT_ONCE = 5;

function MoveList({ comparison, moves, timeZone }: {
  comparison: PlanComparison;
  moves: PlanComparison["moves"];
  timeZone: string;
}) {
  return (
    <ul className="plan-moves">
      {moves.map((move) => (
        <li key={move.block.id}>
          <strong>{move.title}</strong> ({formatDuration(move.minutes)}): {moveTimes(move, timeZone)}.{" "}
          {moveReasons(move, comparison, timeZone)}
        </li>
      ))}
    </ul>
  );
}

/** The AI plan beside the local one: the wishes, the numbers of both, and each block that starts at another time. */
function ComparisonWithLocal({
  comparison,
  onUseLocalPlan,
  plan,
  timeZone,
  workRhythm,
}: {
  comparison: PlanComparison;
  onUseLocalPlan: () => void;
  plan: Plan;
  timeZone: string;
  workRhythm: WorkRhythm;
}) {
  const { moves } = comparison;
  const more = moves.slice(MOVES_AT_ONCE);
  const unplanned = unplannedWishes(plan);
  return (
    <div className="plan-comparison" id={COMPARISON_ID}>
      <table>
        <caption>Beside the local plan</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">AI plan</th>
            <th scope="col">Local plan</th>
          </tr>
        </thead>
        <tbody>
          {comparisonRows(comparison, plan, workRhythm).map(({ ai, label, local, reading }, index) => (
            <tr key={index}>
              <th scope="row">{label}{reading && <small>{reading}</small>}</th>
              <td>{ai}</td>
              <td>{local}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        {unplanned && <p className="unplanned-wishes">{unplanned}</p>}
        <h3>What moved</h3>
        <p>{movesSummary(comparison, plan)}</p>
        <MoveList comparison={comparison} moves={moves.slice(0, MOVES_AT_ONCE)} timeZone={timeZone} />
        {more.length > 0 && (
          <details>
            <summary>{more.length} more</summary>
            <MoveList comparison={comparison} moves={more} timeZone={timeZone} />
          </details>
        )}
        {moves.length > 0 && (
          <button className="ghost-button" onClick={onUseLocalPlan} type="button">Use the local plan</button>
        )}
      </div>
    </div>
  );
}

/**
 * The Plan Review: how the plan fits the week and, for an AI plan, what it
 * changes. `plan` has the numbers it was made with, which the local plan of
 * that moment is held against, and `planNow` those that count now.
 */
export function PlanReviewCard({
  comparison,
  hasStartedWork,
  onUseLocalPlan,
  plan,
  planNow,
  timeZone,
  workRhythm,
}: {
  comparison: PlanComparison | null;
  hasStartedWork: boolean;
  onUseLocalPlan: () => void;
  plan: Plan;
  planNow: Plan;
  timeZone: string;
  workRhythm: WorkRhythm;
}) {
  const isInfeasible = planNow.feasibility === "infeasible";
  return (
    <section className="rail-card explanation-card" data-testid="plan-review-card">
      <span className="section-kicker">{engineLabel(comparison !== null)}</span>
      <h2>How does this plan fit your week?</h2>
      <p className="deterministic-summary">{planSummary(planNow)}</p>
      {comparison ? (
        <ComparisonWithLocal
          comparison={comparison}
          onUseLocalPlan={onUseLocalPlan}
          plan={plan}
          timeZone={timeZone}
          workRhythm={workRhythm}
        />
      ) : (
        <>
          <p className="deterministic-summary"><b>Load balance:</b> {loadBalanceSummary(planNow)}</p>
          <p className={`inline-message ${isInfeasible ? "error" : "local"}`} role="status">
            {isInfeasible ? infeasiblePlanMessage(planNow) : hasStartedWork ? REST_PLAN_MESSAGE : LOCAL_PLAN_MESSAGE}
          </p>
        </>
      )}
      <small>
        {comparison
          ? "The AI chose when each block starts. LoadLens checked every block, and this comparison is its own."
          : "The local scheduler works without an AI call and validates deadlines, availability, non-overlap, daily limits, and workload balance."}
      </small>
    </section>
  );
}
