// Cards of the Weekly Planner's review rail: accepting the plan, confirming
// task estimates, and the tradeoffs the plan discloses.
import type { RefObject } from "react";
import { dayAndTimes, dayName, formatDay, formatTime } from "@/lib/loadlens/calendar-display";
import { clashesOf, type Interruption } from "@/lib/loadlens/clashes";
import { draftsByDeadline, workThatCanWait } from "@/lib/loadlens/later-work";
import type { MissedMeal } from "@/lib/loadlens/routines";
import type {
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  Plan,
  PlanningSettings,
  ScheduledTaskBlock,
} from "@/lib/loadlens/types";
import { zonedIso } from "@/lib/loadlens/zoned-time";
import { formatDuration } from "./calendar";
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

/** Imported deadlines that need a Task Estimate before they can be scheduled, those far ahead folded away. */
export function TaskEstimatesCard({
  cardRef,
  drafts,
  onConfirm,
  onRemove,
  settings,
}: {
  /** For who sends the student here with the keyboard focus. */
  cardRef: RefObject<HTMLElement | null>;
  drafts: ImportedTaskDraft[];
  onConfirm: (task: FlexibleTask) => void;
  onRemove: (id: string) => void;
  settings: PlanningSettings;
}) {
  const { lastDay, later, soon } = draftsByDeadline(drafts, settings);
  const cardOf = (draft: ImportedTaskDraft) => (
    <EstimateCard draft={draft} key={draft.id} onConfirm={onConfirm} onRemove={onRemove} settings={settings} />
  );
  return (
    <section aria-labelledby="estimates-title" className="rail-card estimate-review-card" ref={cardRef} tabIndex={-1}>
      <div className="section-heading compact">
        <div>
          <span className="section-kicker">Estimate needed</span>
          <h2 id="estimates-title">Before planning</h2>
        </div>
        <span className="count-badge">{soon.length}</span>
      </div>
      {soon.length > 0 ? soon.map(cardOf) : (
        <div className="empty-state">
          <span aria-hidden="true">✓</span>
          <strong>{later.length > 0 ? "No estimate needed yet" : "All estimates confirmed"}</strong>
          <p>
            {later.length > 0
              ? "The deadlines below are further ahead. Estimate one when you want to start on it."
              : "Every imported deadline now has enough information to schedule."}
          </p>
        </div>
      )}
      {later.length > 0 && (
        <details className="later-drafts">
          <summary>
            {later.length} more due after {formatDay(zonedIso(lastDay, "12:00", settings.timezone), settings.timezone)}
          </summary>
          {later.map(cardOf)}
        </details>
      )}
    </section>
  );
}

/**
 * What is wrong with the plan, by name: events that overlap, an event on top of
 * work that has started, and Unscheduled Work, also what of it can wait. A task
 * that got no time has no block in the calendar to open it from, and one event can
 * hide another there, so each one can be edited here.
 */
export function TradeoffsCard({
  events,
  interruptions,
  mealsMissed,
  onEdit,
  onEndBlock,
  plan,
  settings,
  tasks,
}: {
  events: FixedEvent[];
  interruptions: Interruption[];
  mealsMissed: MissedMeal[];
  onEdit: (target: CalendarEditTarget) => void;
  onEndBlock: (block: ScheduledTaskBlock, endAt: string) => void;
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
      {clashes.length + interruptions.length + unscheduledTasks.length + mealsMissed.length > 0 ? (
        <div className="attention-list">
          {clashes.map(({ endAt, events: pair, startAt }) => (
            <article key={pair.map((event) => event.id).join()}>
              <span className="priority-dot must" />
              <div>
                <strong>{pair[0].title} and {pair[1].title} overlap</strong>
                <p>{dayAndTimes({ endAt, startAt }, timeZone)}</p>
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
          {interruptions.map(({ block, endAt, event, startAt, workEndAt }) => (
            <article key={`${block.id} ${event.id}`}>
              <span className="priority-dot must" />
              <div>
                <strong>{event.title} and {tasks.find(({ id }) => id === block.taskId)?.title} overlap</strong>
                <p>
                  {dayAndTimes({ endAt, startAt }, timeZone)}. The work has started, so LoadLens leaves it where it is.
                </p>
                <div className="clash-actions">
                  <button className="ghost-button" onClick={() => onEndBlock(block, workEndAt)} type="button">
                    {workEndAt === block.startAt ? "I did not do the work" : `End the work at ${formatTime(workEndAt, timeZone)}`}
                  </button>
                  <button className="ghost-button" onClick={() => onEdit({ kind: "event", event })} type="button">
                    Edit {event.title}
                  </button>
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
