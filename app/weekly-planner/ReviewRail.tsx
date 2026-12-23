// Cards of the Weekly Planner's review rail: accepting the plan, confirming
// task estimates, and the tradeoffs the plan discloses.
import type {
  FlexibleTask,
  ImportedTaskDraft,
  Plan,
  PlanningSettings,
} from "@/lib/loadlens/types";
import { formatDuration } from "./calendar";
import { EstimateCard } from "./EstimateCard";
import { replacementSummary } from "./plan-text";

/** Saves the Proposed Plan as the Accepted Plan, or says that it already is. */
export function AcceptPlanCard({
  acceptedPlan,
  onAccept,
  plan,
}: {
  acceptedPlan: Plan | null;
  onAccept: () => void;
  plan: Plan;
}) {
  const proposalIsAccepted = acceptedPlan?.id === plan.id;
  const isReplacementProposal = acceptedPlan !== null && !proposalIsAccepted;
  return (
    <section className="accept-card">
      <div>
        <span className="section-kicker">Save choice</span>
        <h2>
          {proposalIsAccepted
            ? "Current schedule saved"
            : isReplacementProposal
              ? "Save this replacement?"
              : "Save this schedule?"}
        </h2>
        <p>
          {proposalIsAccepted
            ? "LoadLens will keep this as your chosen schedule until you save a different proposal."
            : isReplacementProposal
              ? `Your saved schedule stays unchanged until you confirm this replacement. ${replacementSummary(plan, acceptedPlan)}`
              : "Marks this version as the schedule you chose, so later replans can be compared with it. This does not register courses or update Canvas."}
        </p>
      </div>
      <button
        className={proposalIsAccepted ? "accepted-button" : "primary-button save-plan-button"}
        disabled={proposalIsAccepted}
        onClick={onAccept}
        type="button"
      >
        {proposalIsAccepted
          ? "✓ Saved"
          : isReplacementProposal
            ? "Save replacement"
            : "Save schedule"}
      </button>
    </section>
  );
}

/** Imported deadlines that need a Task Estimate before they can be scheduled. */
export function TaskEstimatesCard({
  drafts,
  onConfirm,
  settings,
}: {
  drafts: ImportedTaskDraft[];
  onConfirm: (task: FlexibleTask) => void;
  settings: PlanningSettings;
}) {
  return (
    <section className="rail-card estimate-review-card">
      <div className="section-heading compact">
        <div>
          <span className="section-kicker">Estimate needed</span>
          <h2>Before planning</h2>
        </div>
        <span className="count-badge">{drafts.length}</span>
      </div>
      {drafts.length ? (
        drafts.map((draft) => (
          <EstimateCard draft={draft} key={draft.id} onConfirm={onConfirm} settings={settings} />
        ))
      ) : (
        <div className="empty-state">
          <span aria-hidden="true">✓</span>
          <strong>All estimates confirmed</strong>
          <p>Every imported deadline now has enough information to schedule.</p>
        </div>
      )}
    </section>
  );
}

/**
 * Unscheduled Work in the plan, named by task. A task that got no time has no
 * block in the calendar to open it from, so each one can be edited here.
 */
export function TradeoffsCard({
  onEditTask,
  plan,
  tasks,
}: {
  onEditTask: (task: FlexibleTask) => void;
  plan: Plan;
  tasks: FlexibleTask[];
}) {
  const unscheduledTasks = plan.unscheduled.flatMap(({ remainingMinutes, taskId }) => {
    const task = tasks.find((candidate) => candidate.id === taskId);
    return task ? [{ remainingMinutes, task }] : [];
  });
  return (
    <section className="rail-card tradeoffs-review-card">
      <div className="section-heading compact">
        <div>
          <span className="section-kicker">Tradeoffs</span>
          <h2>What needs attention</h2>
        </div>
      </div>
      {unscheduledTasks.length ? (
        <div className="unscheduled-list">
          {unscheduledTasks.map(({ remainingMinutes, task }) => (
            <article key={task.id}>
              <span className={`priority-dot ${task.priority}`} />
              <div>
                <strong>{task.title}</strong>
                <p>{formatDuration(remainingMinutes)} cannot fit before its deadline.</p>
              </div>
              <button
                aria-label={`Edit ${task.title}`}
                className="ghost-button"
                onClick={() => onEditTask(task)}
                type="button"
              >
                Edit
              </button>
            </article>
          ))}
        </div>
      ) : (
        <div className="empty-state quiet">
          <span aria-hidden="true">↗</span>
          <strong>No required work is hidden</strong>
          <p>Could-do tasks may remain optional, but required work has a place.</p>
        </div>
      )}
    </section>
  );
}
