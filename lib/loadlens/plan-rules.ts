import { buildSlots, type DividedWeek } from "./scheduler.ts";
import { MAX_SPLIT_BLOCK_MINUTES, minutesOf, overlaps, SLOT_MS } from "./scheduling-helpers.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";

// The rules that the blocks of every plan keep, for a plan that this scheduler
// did not make just now: the answer of a model, the plan that a request brings
// along, or one that an older LoadLens has saved.

type TimedBlock = Pick<ScheduledTaskBlock, "endAt" | "startAt" | "taskId">;

export type BlockRule = "known-task" | "scheduling-window" | "block-size" | "free-time" | "no-overlap";

/**
 * The first block that breaks a rule, of blocks in the order of their starts:
 * the window and the size of its task, the time that is free, or the block
 * before it.
 */
export function firstMisplaced<Block extends TimedBlock>(
  input: SchedulingInput,
  blocks: readonly Block[],
  { slots }: Pick<DividedWeek, "slots">,
): { block: Block; previous?: Block; rule: BlockRule } | null {
  const taskById = new Map(input.tasks.map((task) => [task.id, task]));
  const freeStarts = new Set(slots.filter(({ occupied }) => !occupied).map(({ start }) => start));

  function brokenRule(block: Block, previous?: Block): BlockRule | null {
    const task = taskById.get(block.taskId);
    if (!task) return "known-task";
    const start = Date.parse(block.startAt);
    const end = Date.parse(block.endAt);
    if (start < Date.parse(task.earliestStartAt) || end > Date.parse(task.deadlineAt)) return "scheduling-window";
    // Once some of a task is done, the blocks that are left can be shorter than
    // the shortest that the scheduler would now make of the rest.
    const isAllowedSize = task.splitting.allowed
      ? minutesOf([block]) <= MAX_SPLIT_BLOCK_MINUTES
      : minutesOf([block]) === task.estimatedMinutes;
    if (!isAllowedSize) return "block-size";
    for (let slot = start; slot < end; slot += SLOT_MS) {
      if (!freeStarts.has(slot)) return "free-time";
    }
    const isInTheWay = previous && overlaps(start, end, Date.parse(previous.startAt), Date.parse(previous.endAt));
    return isInTheWay ? "no-overlap" : null;
  }

  for (const [index, block] of blocks.entries()) {
    const previous = blocks[index - 1];
    const rule = brokenRule(block, previous);
    if (rule) return { block, previous, rule };
  }
  return null;
}

/** Whether a plan keeps the rules and holds all of the input's work, in blocks or as unscheduled. */
export function isPlanOf(
  input: SchedulingInput,
  { blocks, unscheduled }: { blocks: readonly TimedBlock[]; unscheduled: Plan["unscheduled"] },
  week: Pick<DividedWeek, "slots"> = buildSlots(input),
) {
  const left = new Map(input.tasks.map(({ estimatedMinutes, id }) => [id, estimatedMinutes]));
  const take = (taskId: string, minutes: number) => left.set(taskId, (left.get(taskId) ?? 0) - minutes);
  blocks.forEach((block) => take(block.taskId, minutesOf([block])));
  unscheduled.forEach(({ remainingMinutes, taskId }) => take(taskId, remainingMinutes));
  if (![...left.values()].every((minutes) => minutes === 0)) return false;

  const inOrder = [...blocks].sort((one, other) => Date.parse(one.startAt) - Date.parse(other.startAt));
  return firstMisplaced(input, inOrder, week) === null;
}
