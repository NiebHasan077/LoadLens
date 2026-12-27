import { eventsWithCancelled } from "@/lib/loadlens/week-events";
import { CalendarImportDialog } from "./CalendarImport";
import { CalendarItemEditor, type CalendarEditTarget } from "./CalendarItemEditor";
import { EventComposerDialog } from "./EventComposer";
import type { NewTaskContext } from "./new-task";
import { SyllabusDialog } from "./SyllabusDialog";
import { TaskComposerDialog, type EditableTask } from "./TaskComposer";
import type { CanvasCalendar } from "./useCanvasCalendar";
import type { WeeklyPlannerState } from "./useWeeklyPlanner";

/** The one dialog that is open over the week. */
export type WeekDialog =
  | { kind: "edit"; target: CalendarEditTarget }
  | { kind: "event" }
  /** `canvasText` is a Canvas calendar that has just been read. */
  | { kind: "import"; canvasText?: string }
  | { kind: "syllabus" }
  | { kind: "task"; seed?: EditableTask };

/** Why nothing from outside can enter the week on screen, or null when it can. */
function importObstacle({ isDemo, isOver }: WeeklyPlannerState, source: string) {
  if (isDemo) {
    return `This is the demo week, and its dates are set. Reset weekly data starts your own week, which can take your ${source}.`;
  }
  return isOver ? `This week is over. Start the new week first, and then import your ${source} into it.` : null;
}

/** The dialogs that change the week. Each one closes once its change is made. */
export function WeekDialogs({
  canvas,
  dialog,
  newTaskContext,
  onClose,
  onDiscuss,
  planner,
}: {
  canvas: CanvasCalendar;
  dialog: WeekDialog;
  newTaskContext: NewTaskContext;
  onClose: () => void;
  onDiscuss: (target: CalendarEditTarget) => void;
  planner: WeeklyPlannerState;
}) {
  /** The change, and then the end of the dialog that asked for it. */
  function closingAfter<Arguments extends unknown[]>(change: (...given: Arguments) => void) {
    return (...given: Arguments) => {
      change(...given);
      onClose();
    };
  }

  switch (dialog.kind) {
    case "edit":
      return (
        <CalendarItemEditor
          isNextWeek={planner.isNextWeek}
          nextSlot={planner.nextSlot}
          onCancelEvent={closingAfter(planner.cancelEvent)}
          onClose={onClose}
          onDelete={closingAfter((target: CalendarEditTarget) => {
            if (target.kind === "event") planner.deleteEvent(target.event.id);
            else planner.deleteTask(target.task.id);
          })}
          onDiscuss={closingAfter(onDiscuss)}
          onEndBlock={closingAfter(planner.endBlockAt)}
          onSaveEvent={closingAfter(planner.saveEvent)}
          onSaveTask={closingAfter(planner.saveTask)}
          target={dialog.target}
          timeZone={planner.week.timeZone}
        />
      );
    case "event":
      return (
        <EventComposerDialog
          isWeekOver={planner.isOver}
          onAdd={closingAfter(planner.addEvents)}
          onClose={onClose}
          // A class that goes into both weeks has the same id there.
          takenEventIds={[
            ...planner.fixedEvents,
            ...planner.cancelled,
            ...planner.otherWeek ? eventsWithCancelled(planner.otherWeek) : [],
          ].map((event) => event.id)}
          week={planner.week}
        />
      );
    case "import":
      return (
        <CalendarImportDialog
          canvas={canvas}
          canvasText={dialog.canvasText}
          obstacle={importObstacle(planner, "calendar")}
          onAdd={closingAfter(planner.addFromCalendar)}
          onClose={onClose}
          target={planner.importTarget}
        />
      );
    case "syllabus":
      return (
        <SyllabusDialog
          obstacle={importObstacle(planner, "syllabus")}
          onAdd={closingAfter(planner.addFromSyllabus)}
          onClose={onClose}
          target={planner.importTarget}
        />
      );
    case "task":
      return (
        <TaskComposerDialog
          context={newTaskContext}
          initialEditable={dialog.seed}
          isWeekOver={planner.isOver}
          onAdd={closingAfter(planner.addTask)}
          onClose={onClose}
          // A task that goes on in the other week has the same id there.
          takenTaskIds={[...planner.tasks, ...planner.otherWeek?.tasks ?? []].map((task) => task.id)}
        />
      );
  }
}
