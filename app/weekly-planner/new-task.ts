import { fromLocalInput, toLocalInput } from "@/lib/loadlens/date-inputs";
import type { PlanningSettings } from "@/lib/loadlens/types";
import { defaultEditableTask, type EditableTask } from "./TaskComposer";

// A new task that a student starts from a free slot in the calendar.

/** When a new task can start and when the week ends, on the week's own clocks. */
export type NewTaskContext = Pick<PlanningSettings, "horizonEndAt" | "horizonStartAt" | "timezone">;

function slotLocalDateTime(date: string, startMinute: number) {
  const hour = Math.floor(startMinute / 60).toString().padStart(2, "0");
  const minute = (startMinute % 60).toString().padStart(2, "0");
  return `${date}T${hour}:${minute}`;
}

export function canCreateTaskAt(
  { horizonEndAt, horizonStartAt, timezone }: NewTaskContext,
  date: string,
  startMinute: number,
) {
  const startMs = Date.parse(fromLocalInput(slotLocalDateTime(date, startMinute), timezone));
  return startMs >= Date.parse(horizonStartAt) && startMs < Date.parse(horizonEndAt);
}

/** The task form for a slot: up to an hour of work that is due a day later, or when the week ends. */
export function taskAtSlot(context: NewTaskContext, date: string, startMinute: number): EditableTask {
  const earliestStartAt = slotLocalDateTime(date, startMinute);
  const startMs = Date.parse(fromLocalInput(earliestStartAt, context.timezone));
  const deadlineMs = Math.min(startMs + 24 * 60 * 60 * 1000, Date.parse(context.horizonEndAt));
  const availableMinutes = Math.max(15, Math.floor((deadlineMs - startMs) / (15 * 60_000)) * 15);
  const estimatedMinutes = Math.min(60, availableMinutes);
  return {
    ...defaultEditableTask(context),
    title: "",
    earliestStartAt,
    deadlineAt: toLocalInput(new Date(deadlineMs).toISOString(), context.timezone),
    estimatedMinutes: String(estimatedMinutes),
    splittingAllowed: "false",
    minimumBlockMinutes: String(Math.min(30, estimatedMinutes)),
    preferredLocation: "",
  };
}
