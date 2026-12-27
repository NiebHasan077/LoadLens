import { useAccount } from "../Account";
import { ActionCard } from "../ActionCard";
import type { SetupGuideState } from "./useSetupGuide";
import { WorkRhythmChoice } from "./WorkRhythm";

/**
 * Takes a student without any data to a first plan. Each step opens what the
 * planner has for it anyway, and ticks once the week holds what it is about.
 */
export function SetupGuide({
  estimatesNeeded,
  guide: { chooseRhythm, done, rhythm },
  onAddClass,
  onAddTask,
  onClose,
  onEstimate,
  onImport,
  onLoadDemoWeek,
}: {
  /** How many deadlines wait for the student to say how long they take. */
  estimatesNeeded: number;
  guide: SetupGuideState;
  onAddClass: () => void;
  onAddTask: () => void;
  /** Null while the week is empty, which has nothing else to show. */
  onClose: (() => void) | null;
  onEstimate: () => void;
  onImport: () => void;
  /** Null once the demo week would take the place of the student's own work. */
  onLoadDemoWeek: (() => void) | null;
}) {
  const { account } = useAccount();
  const steps = [
    {
      isDone: done.calendar,
      title: "Bring in your calendar",
      text: "Import it from Canvas or a file, and choose what enters your week.",
      button: { label: "Import your calendar", onPress: onImport },
    },
    {
      isDone: done.classes,
      title: "Add missing classes and shifts",
      text: "LoadLens plans around them, and takes them along into the next week.",
      button: { label: "Add a class or shift", onPress: onAddClass },
    },
    {
      isDone: done.rhythm,
      title: "Choose when you like to work",
      text: "LoadLens prefers that time of day where your deadlines allow it.",
      button: null,
    },
    {
      isDone: done.work,
      title: "Say what you have to do",
      ...estimatesNeeded > 0 ? {
        text: "Your deadlines are here. Say how long each one takes, and LoadLens finds the time for it.",
        button: {
          label: `Estimate ${estimatesNeeded} deadline${estimatesNeeded === 1 ? "" : "s"}`,
          onPress: onEstimate,
        },
      } : {
        text: "Give a task its length and its deadline, and LoadLens finds the time for it.",
        button: { label: "Add a task", onPress: onAddTask },
      },
    },
  ];
  const next = steps.findIndex(({ isDone }) => !isDone);

  return (
    <ActionCard
      actions={
        <>
          {onLoadDemoWeek && (
            <button className="ghost-button" onClick={onLoadDemoWeek} type="button">Load demo week</button>
          )}
          {onClose && <button className="ghost-button" onClick={onClose} type="button">Close guide</button>}
        </>
      }
      below={
        <ol className="setup-steps">
          {steps.map(({ button, isDone, text, title }, index) => (
            <li className={index === next ? "next" : ""} key={title}>
              <span className="section-kicker">{isDone ? `✓ Step ${index + 1} done` : `Step ${index + 1}`}</span>
              <h3>{title}</h3>
              <p>{text}</p>
              {button ? (
                <button
                  className={index === next ? "primary-button" : "ghost-button"}
                  onClick={button.onPress}
                  type="button"
                >
                  {button.label}
                </button>
              ) : (
                <WorkRhythmChoice onChange={chooseRhythm} value={rhythm} />
              )}
            </li>
          ))}
        </ol>
      }
      kicker={onClose ? "Getting started" : "Your week is empty"}
      title={next === -1 ? "Your week is set up" : "Set up your week in four steps"}
      titleId="setup-guide-title"
    >
      <p>
        {next === -1
          ? "Your plan is in the calendar below. Add a new task or event when it comes up, and LoadLens plans what is left of the week again."
          : "Take them in any order, and leave out what you do not need."}
        {onLoadDemoWeek && " Or look around first: the demo week shows a sample student’s classes, deadlines and plan."}
      </p>
      {account?.canSignIn && account.email === null && (
        <p>Is your week in an account already? <a href="#account-title">Sign in</a>, and it opens here.</p>
      )}
    </ActionCard>
  );
}
