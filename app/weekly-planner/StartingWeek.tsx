import { weekDatesLabel } from "@/lib/loadlens/calendar-display";
import type { Handover } from "@/lib/loadlens/new-week";
import { ActionCard } from "../ActionCard";

// What the Weekly Planner shows where one week ends and another begins: a
// notice while the saved week loads, and cards for a week that is still empty,
// one that has ended, and one that follows a saved week.

export function OpeningWeek() {
  return (
    <section aria-busy="true" className="page-shell" id="top">
      <h1>Is this week actually doable?</h1>
      <p className="intro-copy">Opening your week…</p>
    </section>
  );
}

/** Offers the demo week only where `onLoadDemoWeek` says it can take the empty week's place. */
export function EmptyWeekCard({
  isNextWeek,
  onAddTask,
  onImport,
  onLoadDemoWeek,
}: {
  isNextWeek: boolean;
  onAddTask: () => void;
  onImport: () => void;
  onLoadDemoWeek: (() => void) | null;
}) {
  return (
    <ActionCard
      actions={
        <>
          {onLoadDemoWeek && (
            <button className="ghost-button" onClick={onLoadDemoWeek} type="button">
              Load demo week
            </button>
          )}
          <button className="ghost-button" onClick={onAddTask} type="button">
            Add a task
          </button>
          <button className="primary-button" onClick={onImport} type="button">
            Import your calendar
          </button>
        </>
      }
      kicker={isNextWeek ? "Next week is empty" : "Your week is empty"}
      title={`Bring in your calendar, or ${onLoadDemoWeek ? "look around first" : "add a task"}`}
      titleId="empty-week-title"
    >
      <p>
        Your calendar holds your classes and deadlines already, and you choose what enters the week. You can also add a task with its duration and deadline, and LoadLens finds the time for it.
        {onLoadDemoWeek && " The demo week shows a sample student’s classes, deadlines and plan."}
      </p>
    </ActionCard>
  );
}

/** For a page that stayed open until its week had ended. */
export function EndedWeekCard({
  isNextPlanned,
  onStartNewWeek,
}: {
  isNextPlanned: boolean;
  onStartNewWeek: () => void;
}) {
  return (
    <ActionCard
      actions={
        <button className="primary-button" onClick={onStartNewWeek} type="button">
          Start the new week
        </button>
      }
      kicker="The current week is over"
      title="Go on to the new week when you are ready"
      titleId="ended-week-title"
    >
      <p>
        {isNextPlanned
          ? "It opens as you planned it, and what is left of each task comes along if it still has time before its deadline."
          : "Classes and work shifts come along at their usual times, and so does what is left of each task that still has time before its deadline. Other events that are over stay behind."}
      </p>
    </ActionCard>
  );
}

const HANDOVER_LINES: Array<[Exclude<keyof Handover, "endedWeek" | "isPlanned">, string]> = [
  ["repeated", "At their usual times"],
  ["stillToDo", "Still to do"],
  ["done", "Counted as done, since their planned time has passed"],
  ["tooLate", "Left behind, with no time before the deadline"],
  ["oneOff", "Left behind, as events that happen once"],
];

/** Says what came along from the week before, until the student closes it. */
export function NewWeekCard({ handover, onClose }: { handover: Handover; onClose: () => void }) {
  const lines = HANDOVER_LINES.filter(([part]) => handover[part].length > 0);
  if (lines.length === 0) return null;
  return (
    <ActionCard
      actions={
        <button className="ghost-button" onClick={onClose} type="button">
          Got it
        </button>
      }
      kicker="A new week"
      title={`Your week of ${weekDatesLabel(handover.endedWeek)} is over, so here is ${handover.isPlanned ? "the one you planned" : "a new one to plan"}`}
      titleId="new-week-title"
    >
      <ul>
        {lines.map(([part, label]) => (
          <li key={part}><b>{label}:</b> {handover[part].join(", ")}</li>
        ))}
      </ul>
      <p>
        Not quite right? Add a task or event again, or open one in the calendar to change or delete it. Reset weekly data starts an empty week instead.
      </p>
    </ActionCard>
  );
}
