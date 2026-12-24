// Cards of the Weekly Planner's review rail: accepting the plan, confirming
// task estimates, and the tradeoffs the plan discloses.
import { formatTime } from "@/lib/loadlens/calendar-display";
import { clashesOf } from "@/lib/loadlens/clashes";
import { workThatCanWait } from "@/lib/loadlens/later-work";
import type { MissedMeal } from "@/lib/loadlens/routines";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  Plan,
  PlanningSettings,
} from "@/lib/loadlens/types";
import { localDate } from "@/lib/loadlens/zoned-time";
import { dayName, formatDuration } from "./calendar";
import type { CalendarEditTarget } from "./CalendarItemEditor";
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
  onRemove,
  settings,
}: {
  drafts: ImportedTaskDraft[];
  onConfirm: (task: FlexibleTask) => void;
  onRemove: (id: string) => void;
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
          <EstimateCard draft={draft} key={draft.id} onConfirm={onConfirm} onRemove={onRemove} settings={settings} />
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
 * What is wrong with the plan, by name: events that overlap, and Unscheduled
 * Work, also what of it can wait. A task that got no time has no block in the
 * calendar to open it from, and one event can hide another there, so each one
 * can be edited here.
 */
export function TradeoffsCard({
  events,
  mealsMissed,
  onEdit,
  plan,
  settings,
  tasks,
}: {
  events: FixedEvent[];
  mealsMissed: MissedMeal[];
  onEdit: (target: CalendarEditTarget) => void;
  plan: Plan;
  settings: PlanningSettings;
  tasks: FlexibleTask[];
}) {
  const { timezone: timeZone } = settings;
  const clashes = clashesOf(plan, events);
  const canWait = workThatCanWait({ settings, tasks }, plan.unscheduled);
  const unscheduledTasks = plan.unscheduled.flatMap(({ remainingMinutes, taskId }) => {
    const task = tasks.find((candidate) => candidate.id === taskId);
    return task ? [{ canWait: canWait.has(taskId), remainingMinutes, task }] : [];
  }).sort((left, right) => Number(left.canWait) - Number(right.canWait));
  return (
    <section className="rail-card tradeoffs-review-card">
      <div className="section-heading compact">
        <div>
          <span className="section-kicker">Tradeoffs</span>
          <h2>What needs attention</h2>
        </div>
      </div>
      {clashes.length + unscheduledTasks.length + mealsMissed.length > 0 ? (
        <div className="attention-list">
          {clashes.map(({ endAt, events: pair, startAt }) => (
            <article key={pair.map((event) => event.id).join()}>
              <span className="priority-dot must" />
              <div>
                <strong>{pair[0].title} and {pair[1].title} overlap</strong>
                <p>
                  {dayName(localDate(startAt, timeZone))}, {formatTime(startAt, timeZone)} to {formatTime(endAt, timeZone)}
                </p>
                <div className="clash-actions">
                  {pair.map((event) => (
                    <button className="ghost-button" key={event.id} onClick={() => onEdit({ kind: "event", event })} type="button">
                      Edit {event.title}
                    </button>
                  ))}
                </div>
              </div>
            </article>
          ))}
          {unscheduledTasks.map(({ canWait, remainingMinutes, task }) => (
            <article key={task.id}>
              <span className={`priority-dot ${task.priority}`} />
              <div>
                <strong>{task.title}</strong>
                <p>{formatDuration(remainingMinutes)} {canWait ? "can wait until the week after." : "cannot fit before its deadline."}</p>
              </div>
              <button
                aria-label={`Edit ${task.title}`}
                className="ghost-button"
                onClick={() => onEdit({ kind: "task", task })}
                type="button"
              >
                Edit
              </button>
            </article>
          ))}
          {mealsMissed.map(({ date, title }) => (
            <p className="missed-meal" key={`${date} ${title}`}>
              {dayName(date)} leaves no half hour for {title.toLowerCase()}.
            </p>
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
