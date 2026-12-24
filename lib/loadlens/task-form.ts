import { LONGEST_TASK_MINUTES, LONGEST_TITLE } from "./planner-items.ts";
import { longestMinimumBlock, MAX_SPLIT_BLOCK_MINUTES, SLOT_MINUTES } from "./scheduling-helpers.ts";
import type { FlexibleTask } from "./types.ts";

function isSlots(minutes: number) {
  return minutes > 0 && minutes % SLOT_MINUTES === 0;
}

/** Why a task that a student entered cannot be planned, in words for them, or null. */
export function problemWithTask({ deadlineAt, earliestStartAt, estimatedMinutes, splitting, title }: Pick<
  FlexibleTask,
  "deadlineAt" | "earliestStartAt" | "estimatedMinutes" | "splitting" | "title"
>) {
  if (!title) return "Give the task a name.";
  if (title.length > LONGEST_TITLE) return `Keep the name to ${LONGEST_TITLE} characters.`;
  if (!isSlots(estimatedMinutes)) return "Duration must be a positive multiple of 15 minutes.";
  if (estimatedMinutes > LONGEST_TASK_MINUTES) {
    return "A task can take at most 1,440 minutes, which is 24 hours. Enter longer work as several tasks.";
  }
  if (splitting.allowed) {
    const { minimumBlockMinutes } = splitting;
    if (!isSlots(minimumBlockMinutes) || minimumBlockMinutes > estimatedMinutes) {
      return "Minimum block must be a 15-minute multiple no longer than the task.";
    }
    const longest = longestMinimumBlock(estimatedMinutes);
    if (minimumBlockMinutes > longest) {
      return `LoadLens splits a task into blocks of at most ${MAX_SPLIT_BLOCK_MINUTES} minutes. This one needs a minimum block of ${longest} minutes or less to add up.`;
    }
  }
  if (Date.parse(earliestStartAt) >= Date.parse(deadlineAt)) {
    return "The deadline must be after the earliest start.";
  }
  return null;
}
