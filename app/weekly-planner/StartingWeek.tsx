import type { ReactNode } from "react";
import { weekDatesLabel } from "@/lib/loadlens/calendar-display";
import type { Handover } from "@/lib/loadlens/new-week";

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

function WeekCard({
  actions,
  children,
  kicker,
  title,
  titleId,
}: {
  actions: ReactNode;
  children: ReactNode;
  kicker: string;
  title: string;
  titleId: string;
}) {
  return (
    <section aria-labelledby={titleId} className="week-card">
      <div>
        <span className="section-kicker">{kicker}</span>
        <h2 id={titleId}>{title}</h2>
        {children}
      </div>
      <div className="week-card-actions">{actions}</div>
    </section>
  );
}

export function EmptyWeekCard({
  onAddTask,
  onImport,
  onLoadDemoWeek,
}: {
  onAddTask: () => void;
  onImport: () => void;
  onLoadDemoWeek: () => void;
}) {
  return (
    <WeekCard
      actions={
        <>
          <button className="ghost-button" onClick={onLoadDemoWeek} type="button">
            Load demo week
          </button>
          <button className="ghost-button" onClick={onAddTask} type="button">
            Add a task
          </button>
          <button className="primary-button" onClick={onImport} type="button">
            Import your calendar
          </button>
        </>
      }
      kicker="Your week is empty"
      title="Bring in your calendar, or look around first"
      titleId="empty-week-title"
    >
      <p>
        Your calendar holds your classes and deadlines already, and you choose what enters the week. You can also add a task with its duration and deadline, and LoadLens finds the time for it. The demo week shows a sample student&apos;s classes, deadlines and plan.
      </p>
    </WeekCard>
  );
}

/** For a page that stayed open until its week had ended. */
export function EndedWeekCard({ onStartNewWeek }: { onStartNewWeek: () => void }) {
  return (
    <WeekCard
      actions={
        <button className="primary-button" onClick={onStartNewWeek} type="button">
          Start the new week
        </button>
      }
      kicker="This week is over"
      title="Go on to the new week when you are ready"
      titleId="ended-week-title"
    >
      <p>
        Classes and work shifts come along at their usual times, and so does what is left of each task that still has time before its deadline. Other events that are over stay behind.
      </p>
    </WeekCard>
  );
}

const HANDOVER_LINES: Array<[Exclude<keyof Handover, "endedWeek">, string]> = [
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
    <WeekCard
      actions={
        <button className="ghost-button" onClick={onClose} type="button">
          Got it
        </button>
      }
      kicker="A new week"
      title={`Your week of ${weekDatesLabel(handover.endedWeek)} is over, so here is a new one to plan`}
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
    </WeekCard>
  );
}
