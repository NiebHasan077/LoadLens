import { formatDuration, weekDatesLabel } from "@/lib/loadlens/calendar-display";
import type { Handover } from "@/lib/loadlens/persistence";
import type { FlexibleTask } from "@/lib/loadlens/types";
import { ActionCard } from "../ActionCard";
import { DoneChoice } from "./DoneChoice";

// What the Weekly Planner shows where one week ends and another begins: a
// notice while the saved week loads, and cards for a next week that is still
// empty, a week that has ended, and one that follows a saved week.

export function OpeningWeek() {
  return (
    <section aria-busy="true" className="page-shell" id="top">
      <h1>Is this week actually doable?</h1>
      <p className="intro-copy">Opening your week…</p>
    </section>
  );
}

/** For a next week that the student looks at before anything is in it. */
export function EmptyNextWeekCard({ onAddTask, onImport }: { onAddTask: () => void; onImport: () => void }) {
  return (
    <ActionCard
      actions={
        <>
          <button className="ghost-button" onClick={onAddTask} type="button">
            Add a task
          </button>
          <button className="primary-button" onClick={onImport} type="button">
            Import your calendar
          </button>
        </>
      }
      kicker="Next week is empty"
      title="Bring in your calendar, or add a task"
      titleId="empty-week-title"
    >
      <p>
        Your calendar holds your classes and deadlines already, and you choose what enters the week. You can also add a task with its duration and deadline, and LoadLens finds the time for it.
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

const COUNTED_AS_DONE = "Counted as done, since their planned time has passed";
const HANDOVER_LINES: Array<[Exclude<keyof Handover, "doneWork" | "endedWeek" | "isPlanned">, string]> = [
  ["repeated", "At their usual times"],
  ["stillToDo", "Still to do"],
  ["done", COUNTED_AS_DONE],
  ["tooLate", "Left behind, with no time before the deadline"],
  ["oneOff", "Left behind, as events that happen once"],
];

/**
 * Says what came along from the week before. It stays, also after a reload, until
 * the student closes it. Until then they can say which work that counts as done was not.
 */
export function NewWeekCard({
  handover,
  nextSlot,
  onClose,
  onWorkBack,
}: {
  handover: Handover;
  /** The next quarter hour. No work comes back once its deadline is not later. */
  nextSlot: number;
  onClose: () => void;
  onWorkBack: (work: FlexibleTask, doneMinutes: number) => void;
}) {
  const { doneWork } = handover;
  const stillDue = doneWork?.filter(({ deadlineAt }) => Date.parse(deadlineAt) > nextSlot) ?? [];
  // The rows below say it in full.
  const lines = HANDOVER_LINES.filter(([part]) => handover[part].length > 0 && !(part === "done" && doneWork));
  if (lines.length === 0 && stillDue.length === 0) return null;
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
      {lines.length > 0 && (
        <ul>
          {lines.map(([part, label]) => (
            <li key={part}><b>{label}:</b> {handover[part].join(", ")}</li>
          ))}
        </ul>
      )}
      {stillDue.length > 0 && (
        <div className="choice-rows">
          <p id="done-work-title"><b>{COUNTED_AS_DONE}.</b> Say so if you did not do all of it:</p>
          <ul aria-labelledby="done-work-title">
            {stillDue.map((work) => (
              <li key={`${work.id} ${work.estimatedMinutes}`}>
                <span>{work.title}, {formatDuration(work.estimatedMinutes)}</span>
                <DoneChoice
                  minutes={work.estimatedMinutes}
                  onChoose={(doneMinutes) => onWorkBack(work, doneMinutes)}
                  title={work.title}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
      <p>
        Not quite right? Add a task or event again, or open one in the calendar to change or delete it. Reset weekly data starts an empty week instead.
      </p>
    </ActionCard>
  );
}
