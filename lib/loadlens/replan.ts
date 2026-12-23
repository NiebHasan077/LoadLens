import { isDemoWeek } from "./fixtures.ts";
import { buildPlan, calculateLoadBalance, datesWithFreeTime, measurePlan } from "./scheduler.ts";
import {
  MAX_SPLIT_BLOCK_MINUTES,
  minutesOf,
  roundUpToSlot,
  SLOT_MINUTES,
  SLOT_MS,
  stableHash,
} from "./scheduling-helpers.ts";
import type { FlexibleTask, Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { localDate, toZonedIso } from "./zoned-time.ts";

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

/** The task with only its remaining minutes to plan, or nothing when it is done. */
function whatIsLeft(task: FlexibleTask, doneMinutes: number): FlexibleTask[] {
  if (doneMinutes === 0) return [task];
  const estimatedMinutes = task.estimatedMinutes - doneMinutes;
  if (estimatedMinutes <= 0) return [];
  if (!task.splitting.allowed) return [{ ...task, estimatedMinutes }];
  // The student's shortest block may no longer divide what is left: 150
  // minutes are not two blocks of 90 to 120. Then the blocks get shorter.
  const blockCount = Math.ceil(estimatedMinutes / MAX_SPLIT_BLOCK_MINUTES);
  const evenBlockMinutes = Math.floor(estimatedMinutes / blockCount / SLOT_MINUTES) * SLOT_MINUTES;
  const minimumBlockMinutes = Math.min(task.splitting.minimumBlockMinutes, evenBlockMinutes);
  return [{ ...task, estimatedMinutes, splitting: { allowed: true, minimumBlockMinutes } }];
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
        whatIsLeft(task, minutesOf(started.filter((block) => block.taskId === task.id)))),
      availability: input.availability.filter(isAhead),
      settings: {
        ...input.settings,
        // Once the week is over no availability is left, but its horizon must stay valid.
        horizonStartAt: toZonedIso(Math.min(from, Date.parse(horizonEndAt) - SLOT_MS), timezone),
      },
    },
  };
}

/** Puts the started blocks back into a plan for the rest of the week, and counts them in its numbers. */
export function withStarted({ input, started }: RestOfWeek, plan: Plan): Plan {
  if (started.length === 0) return plan;
  const { timezone } = input.settings;
  const blocks = [...started, ...plan.blocks].sort(byStart);
  // The balance covers the days that can still change, with what today already holds.
  const dates = datesWithFreeTime(input);
  const balance = calculateLoadBalance(
    blocks.filter((block) => dates.includes(localDate(block.startAt, timezone))),
    timezone,
    dates,
  );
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
 * moment it was made.
 */
export function planAsOf(input: SchedulingInput, plan: Plan, now: number): Plan {
  const rest = restOfWeek(input, plan, now);
  if (rest.input === input) return plan;
  const { unscheduled } = plan;
  const blocks = plan.blocks.filter((block) => !hasStarted(block, now));
  const ahead = { ...plan, blocks, ...measurePlan(rest.input, { blocks, unscheduled }) };
  const { feasibility, metrics, issues } = withStarted(rest, ahead);
  return { ...plan, feasibility, metrics, issues };
}
