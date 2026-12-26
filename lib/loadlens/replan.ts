import { isDemoWeek } from "./fixtures.ts";
import { isPlanOf } from "./plan-rules.ts";
import { buildPlan, calculateLoadBalance, datesWithFreeTime, measurePlan } from "./scheduler.ts";
import {
  blockKey,
  longestMinimumBlock,
  minutesOf,
  roundUpToSlot,
  SLOT_MS,
  stableHash,
} from "./scheduling-helpers.ts";
import type { FlexibleTask, Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { toZonedIso } from "./zoned-time.ts";

// Planning in the middle of a week. Work that has started stays where it is
// and counts as done, and only what is left of each task is planned, from the
// next quarter hour on. The demo week has fixed dates, so it is always
// planned whole.

/** What is still to plan of a week, and the blocks of its plan that have started. */
export type RestOfWeek = { input: SchedulingInput; started: ScheduledTaskBlock[] };

function byStart(left: ScheduledTaskBlock, right: ScheduledTaskBlock) {
  return Date.parse(left.startAt) - Date.parse(right.startAt);
}

/** Whether a block has begun at `now`, or begins before the next quarter hour. */
function hasStarted(block: ScheduledTaskBlock, now: number) {
  return Date.parse(block.startAt) < roundUpToSlot(now);
}

/**
 * The task with this much work instead of its own. The student's shortest block
 * may not divide that: 150 minutes are not two blocks of 90 to 120. Then the
 * blocks get shorter.
 */
export function withEstimate(task: FlexibleTask, estimatedMinutes: number): FlexibleTask {
  if (!task.splitting.allowed) return { ...task, estimatedMinutes };
  const minimumBlockMinutes =
    Math.min(task.splitting.minimumBlockMinutes, longestMinimumBlock(estimatedMinutes));
  return { ...task, estimatedMinutes, splitting: { allowed: true, minimumBlockMinutes } };
}

/** The task without these minutes of its work, or nothing when they are all of it. */
export function withoutMinutes(task: FlexibleTask, minutes: number): FlexibleTask[] {
  if (minutes === 0) return [task];
  const left = task.estimatedMinutes - minutes;
  return left > 0 ? [withEstimate(task, left)] : [];
}

/** Divides a week at `now` into the blocks of `plan` that have started and what is still to plan. */
export function restOfWeek(input: SchedulingInput, plan: Plan | null, now: number): RestOfWeek {
  const { horizonStartAt, horizonEndAt, timezone } = input.settings;
  const nextSlot = roundUpToSlot(now);
  if (isDemoWeek(input.settings) || nextSlot <= Date.parse(horizonStartAt)) {
    return { input, started: [] };
  }
  // The new plan numbers its own blocks from 1, so these get ids of their own.
  const started = input.tasks
    .flatMap((task) => (plan?.blocks ?? [])
      .filter((block) => block.taskId === task.id && hasStarted(block, now))
      .map((block, index) => ({ ...block, id: `${task.id}-started-${index + 1}` })))
    .sort(byStart);
  // A block in progress keeps its time, so the rest starts after it.
  const from = Math.max(nextSlot, ...started.map((block) => Date.parse(block.endAt)));
  const isAhead = ({ endAt }: { endAt: string }) => Date.parse(endAt) > from;
  return {
    started,
    input: {
      fixedEvents: input.fixedEvents.filter(isAhead),
      tasks: input.tasks.flatMap((task) =>
        withoutMinutes(task, minutesOf(started.filter((block) => block.taskId === task.id)))),
      availability: input.availability.filter(isAhead),
      settings: {
        ...input.settings,
        // Once the week is over no availability is left, but its horizon must stay valid.
        horizonStartAt: toZonedIso(Math.min(from, Date.parse(horizonEndAt) - SLOT_MS), timezone),
      },
    },
  };
}

/** The blocks of a plan that had not started when the week was divided. */
export function blocksAhead({ started }: RestOfWeek, { blocks }: Plan) {
  const kept = new Set(started.map(blockKey));
  return blocks.filter((block) => !kept.has(blockKey(block)));
}

/**
 * The plan in which a started block ends at `endAt`, because the student does
 * not do the rest, or without the block when that is all of it. A replan then
 * plans those minutes again.
 */
export function withBlockEnding(plan: Plan, block: ScheduledTaskBlock, endAt: string): Plan {
  const done = Date.parse(endAt) > Date.parse(block.startAt) ? [{ ...block, endAt }] : [];
  return { ...plan, blocks: plan.blocks.flatMap((other) => blockKey(other) === blockKey(block) ? done : [other]) };
}

/** The block up to where work that has started since took its place, or nothing if that took all of it. */
function untilReplaced(block: ScheduledTaskBlock, startedSince: ScheduledTaskBlock[]): ScheduledTaskBlock[] {
  const start = Date.parse(block.startAt);
  const endAt = startedSince
    .filter((other) => Date.parse(other.endAt) > start)
    .map((other) => other.startAt)
    .reduce((first, next) => Date.parse(next) < Date.parse(first) ? next : first, block.endAt);
  return Date.parse(endAt) > start ? [{ ...block, endAt }] : [];
}

/**
 * The plan at `now` with started blocks back in it that a change had taken out or
 * cut short. They count as done again, up to the moment other work took their place.
 */
export function withBlocksBack(
  input: SchedulingInput,
  plan: Plan,
  takenOut: ScheduledTaskBlock[],
  now: number,
): Plan {
  const isCutShort = (block: ScheduledTaskBlock) =>
    takenOut.some(({ startAt, taskId }) => taskId === block.taskId && startAt === block.startAt);
  const others = { ...plan, blocks: plan.blocks.filter((block) => !isCutShort(block)) };
  const { started } = restOfWeek(input, others, now);
  const returning = takenOut.flatMap((block) => untilReplaced(block, started));
  return { ...plan, blocks: [...others.blocks, ...returning].sort(byStart) };
}

/** Puts the started blocks back into a plan for the rest of the week, and counts them in its numbers. */
export function withStarted({ input, started }: RestOfWeek, plan: Plan): Plan {
  if (started.length === 0) return plan;
  const blocks = [...started, ...plan.blocks].sort(byStart);
  // The balance covers the days that can still change, with what today already holds.
  const balance = calculateLoadBalance(blocks, input.settings.timezone, datesWithFreeTime(input));
  const startedHash = stableHash(JSON.stringify(started));
  return {
    ...plan,
    id: `${plan.id}-${startedHash}`,
    inputFingerprint: `${plan.inputFingerprint}-${startedHash}`,
    blocks,
    metrics: {
      ...plan.metrics,
      scheduledMinutes: plan.metrics.scheduledMinutes + minutesOf(started),
      peakDailyFlexibleMinutes: balance.peakDailyFlexibleMinutes,
      dailyFlexibleLoadSpreadMinutes: balance.dailyFlexibleLoadSpreadMinutes,
      dailyFlexibleAverageMinutes: balance.dailyFlexibleAverageMinutes,
      activeFlexibleDays: balance.activeFlexibleDays,
    },
  };
}

/** The local scheduler's plan for the rest of the week, with the started blocks in it. */
export function planRest(rest: RestOfWeek): Plan {
  return withStarted(rest, buildPlan(rest.input, rest.started));
}

/** Replans a week at `now`, where `plan` is the plan the student has followed so far. */
export function planAt(input: SchedulingInput, plan: Plan | null, now: number): Plan {
  return planRest(restOfWeek(input, plan, now));
}

/**
 * The plan with its status, its numbers and what needs attention as of `now`:
 * those of a replan that moves nothing. A plan itself keeps the ones of the
 * moment it was made, which can be from before a rule for them changed.
 */
export function planAsOf(input: SchedulingInput, plan: Plan, now: number): Plan {
  const rest = restOfWeek(input, plan, now);
  const { unscheduled } = plan;
  const blocks = blocksAhead(rest, plan);
  const ahead = { ...plan, blocks, ...measurePlan(rest.input, { blocks, unscheduled }) };
  const { feasibility, metrics, issues } = withStarted(rest, ahead);
  return { ...plan, feasibility, metrics, issues };
}

/** Whether the same work has started by `now` in two plans of a week, so that one can take the other's place. */
export function haveSameStart(input: SchedulingInput, one: Plan, other: Plan, now: number) {
  const [started, startedInOther] = [one, other].map((plan) => restOfWeek(input, plan, now).started.map(blockKey));
  return started.join() === startedInOther.join();
}

/**
 * The local plan that an AI plan for the week from `now` on is held against:
 * `had`, the one that the student has had. The scheduler makes another one when
 * `had` is no plan for exactly what is left, for instance because other work has
 * started in `plan`, the one on screen.
 */
export function localPlanFor(input: SchedulingInput, plan: Plan, had: Plan | undefined, now: number): Plan {
  const rest = restOfWeek(input, plan, now);
  const stillFits = had !== undefined
    && isPlanOf(rest.input, { blocks: blocksAhead(rest, had), unscheduled: had.unscheduled });
  return stillFits ? had : planRest(rest);
}
