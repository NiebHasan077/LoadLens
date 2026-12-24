import { arrayOf, ContractError, object, string } from "./contract.ts";
import {
  planningContextFromBaseline,
  type ClaudePlanningContext,
  type DividedWeek,
  type PlanningContextOptions,
} from "./planning-context.ts";
import {
  buildPlan,
  buildSlots,
  calculateLoadBalance,
  measurePlan,
  reserveConsumedMinutes,
} from "./scheduler.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { MAX_SPLIT_BLOCK_MINUTES, overlaps, SLOT_MS, stableHash } from "./scheduling-helpers.ts";
import { readWishes, weighWishes, WISH_ENTRIES } from "./wishes.ts";
import { toZonedIso } from "./zoned-time.ts";

/** What is wrong with an AI plan that LoadLens turns down, in a word that the log may hold. */
export type RejectionReason =
  | "shape"
  | "coverage"
  | "start"
  | "overlap"
  | "reserve"
  | "wishes"
  | "balance"
  | "unchanged";

/**
 * An AI plan that LoadLens turns down. The message tells the model what to
 * repair. It can name the student's tasks, so only the reason may be logged.
 */
export class PlanRejection extends Error {
  reason: RejectionReason;

  constructor(reason: RejectionReason, message: string) {
    super(message);
    this.name = "PlanRejection";
    this.reason = reason;
  }
}

/**
 * The schedule output format, the same for every request, so the provider
 * compiles it once and can cache it (S1). The block IDs and each block's legal
 * start times travel in the prompt's planning context instead, and
 * `placedBlocks` rejects any start that is not one of them. The wishes come
 * first, so that the model has read them when it places the work. It gives no
 * reasons: `plan-comparison.ts` says what its plan changes, from facts.
 */
const CLAUDE_SCHEDULE_CONTRACT = object({
  wishes: WISH_ENTRIES,
  placements: arrayOf(
    object({
      blockId: string("A required block ID from the planning context."),
      startAt: string("One of that block's candidateStartAts, copied exactly."),
    }),
    "One entry for every required block ID in the planning context, each exactly once.",
  ),
});

export const CLAUDE_SCHEDULE_SCHEMA = CLAUDE_SCHEDULE_CONTRACT.schema;

// Shape problems keep the wording the logs and tests know, followed by the
// contract's path; the message never carries a value.
function checkScheduleShape(value: unknown) {
  try {
    return CLAUDE_SCHEDULE_CONTRACT.check(value);
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    let problem = "an unexpected schedule shape";
    if (error.path.startsWith("wishes[")) problem = "an invalid wish";
    if (error.path.startsWith("placements[")) problem = "an invalid placement";
    throw new PlanRejection("shape", `Claude returned ${problem}: ${error.message}`);
  }
}

type ScheduleAnswer = ReturnType<typeof checkScheduleShape>;

/** The block for each of the model's placements, with its task and length from the context. */
function placedBlocks(output: ScheduleAnswer, context: ClaudePlanningContext) {
  const requiredBlocks = context.tasks.flatMap((task) =>
    task.requiredBlocks.map((block) => ({
      ...block,
      taskId: task.id,
    }))
  );
  const placements = new Map(output.placements.map(({ blockId, startAt }) => [blockId, startAt]));
  if (
    output.placements.length !== requiredBlocks.length ||
    !requiredBlocks.every((block) => placements.has(block.id))
  ) {
    throw new PlanRejection("coverage", "Claude did not place every required block exactly once");
  }
  return requiredBlocks.map((requiredBlock) => {
    const start = Date.parse(placements.get(requiredBlock.id) ?? "");
    if (!Number.isFinite(start)) {
      throw new PlanRejection("start", `Claude returned an invalid placement for ${requiredBlock.id}`);
    }
    const localStartAt = toZonedIso(start, context.timezone);
    if (!requiredBlock.candidateStartAts.includes(localStartAt)) {
      throw new PlanRejection(
        "start",
        `Claude chose ${localStartAt} for ${requiredBlock.id}, which is not one of its candidateStartAts`,
      );
    }
    return {
      blockId: requiredBlock.id,
      taskId: requiredBlock.taskId,
      startAt: new Date(start).toISOString(),
      endAt: new Date(
        start + requiredBlock.durationMinutes * 60_000,
      ).toISOString(),
    };
  });
}

function blockSignature(
  blocks: Array<{ taskId: string; startAt: string; endAt: string }>,
) {
  return JSON.stringify(
    [...blocks]
      .map(({ taskId, startAt, endAt }) => ({
        taskId,
        startAt: new Date(Date.parse(startAt)).toISOString(),
        endAt: new Date(Date.parse(endAt)).toISOString(),
      }))
      .sort(
        (left, right) =>
          Date.parse(left.startAt) - Date.parse(right.startAt) ||
          left.taskId.localeCompare(right.taskId),
      ),
  );
}

export type PreparedClaudeSchedule =
  | { feasible: false; baseline: Plan }
  | {
      feasible: true;
      baseline: Plan;
      context: ClaudePlanningContext;
      /** The plan in the model's answer. Throws a PlanRejection when it breaks a rule. */
      validate: (value: unknown) => Plan;
    };

function mustWorkFits(baseline: Plan) {
  return (
    baseline.feasibility !== "infeasible" &&
    baseline.metrics.unscheduledMustMinutes === 0
  );
}

/**
 * Runs the scheduler once for a schedule request. The baseline plan it returns
 * feeds the planning context and every validation of a model candidate, so a
 * request with several attempts does not run the scheduler again.
 */
export function prepareClaudeSchedule(
  input: SchedulingInput,
  options: PlanningContextOptions = {},
): PreparedClaudeSchedule {
  const baseline = buildPlan(input);
  if (!mustWorkFits(baseline)) return { feasible: false, baseline };
  const week = buildSlots(input);
  const context = planningContextFromBaseline(input, baseline, options, week);
  return {
    feasible: true,
    baseline,
    context,
    validate: (value) => validateAgainstBaseline(input, value, context, baseline, week),
  };
}

export function validateClaudeSchedule(
  input: SchedulingInput,
  value: unknown,
  suppliedContext?: ClaudePlanningContext,
): Plan {
  const baseline = buildPlan(input);
  if (!mustWorkFits(baseline)) {
    throw new Error(
      "Claude cannot generate a complete proposal while must-do work remains unscheduled",
    );
  }
  const week = buildSlots(input);
  return validateAgainstBaseline(
    input,
    value,
    suppliedContext ?? planningContextFromBaseline(input, baseline, {}, week),
    baseline,
    week,
  );
}

/**
 * Holds blocks, in order of time, against the week itself: the window and block
 * sizes of their task, the time that is free, and one another. A start from the
 * context already promises all but the last, and is not taken at its word.
 */
function assertBlocksFit(
  input: SchedulingInput,
  blocks: ReturnType<typeof placedBlocks>,
  { slots }: DividedWeek,
) {
  const taskById = new Map(input.tasks.map((task) => [task.id, task]));
  const freeStarts = new Set(slots.filter(({ occupied }) => !occupied).map(({ start }) => start));
  blocks.forEach((block, index) => {
    const task = taskById.get(block.taskId);
    if (!task) throw new PlanRejection("start", `Unknown task in Claude candidate: ${block.taskId}`);
    const start = Date.parse(block.startAt);
    const end = Date.parse(block.endAt);
    if (start < Date.parse(task.earliestStartAt) || end > Date.parse(task.deadlineAt)) {
      throw new PlanRejection("start", `Claude placed ${task.id} outside its valid scheduling window`);
    }
    const duration = (end - start) / 60_000;
    const isAllowedSize = task.splitting.allowed
      ? duration >= task.splitting.minimumBlockMinutes && duration <= MAX_SPLIT_BLOCK_MINUTES
      : duration === task.estimatedMinutes;
    if (!isAllowedSize) {
      throw new PlanRejection("start", `Claude used a ${duration}-minute block for ${task.id}, which it does not allow`);
    }
    for (let cursor = start; cursor < end; cursor += SLOT_MS) {
      if (!freeStarts.has(cursor)) {
        throw new PlanRejection("start", `Claude used unavailable time for ${task.id}`);
      }
    }
    const previous = blocks[index - 1];
    if (previous && overlaps(start, end, Date.parse(previous.startAt), Date.parse(previous.endAt))) {
      const placement = ({ blockId, endAt, startAt }: typeof block) => {
        const [from, to] = [startAt, endAt].map((time) => toZonedIso(time, input.settings.timezone));
        return `${blockId} (${from}–${to})`;
      };
      throw new PlanRejection(
        "overlap",
        `Overlapping placements: ${placement(previous)} and ${placement(block)}. Choose a different supplied candidateStartAt for at least one of these block IDs.`,
      );
    }
  });
}

/** The wishes in the model's answer. Without words from the student there are none, whatever it says. */
function wishesInAnswer({ wishes: entries }: ScheduleAnswer, { tasks, wishes }: ClaudePlanningContext) {
  if (!wishes) return null;
  try {
    return {
      inWords: wishes.inWords,
      read: readWishes(entries, {
        inWords: wishes.inWords,
        dates: wishes.days.map(({ date }) => date),
        taskIds: tasks.map(({ id }) => id),
      }),
    };
  } catch (error) {
    throw new PlanRejection("wishes", `Claude misread the wishes: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

/**
 * Holds a plan against the student's wishes, and its days against one another.
 * The busiest day may be busier than in the local plan only when that brings
 * the plan nearer to the wishes.
 */
function assertWorthwhile(
  plan: Plan,
  baseline: Plan,
  { loadBalance, timezone, wishes }: ClaudePlanningContext,
) {
  const weighed = weighWishes(plan.wishes?.read ?? [], plan.blocks, baseline.blocks, timezone);
  const against = weighed.reduce((total, { minutes }) => total + minutes, 0);
  const localAgainst = weighed.reduce((total, { localMinutes }) => total + localMinutes, 0);
  if (against > localAgainst) {
    const each = weighed.map(({ localMinutes, minutes, wish }, index) =>
      `wishes[${index}] (${wish.kind}): ${minutes}, and ${localMinutes} in LoadLens's own plan`);
    throw new PlanRejection(
      "wishes",
      `Claude's schedule has ${against} minutes of work that go against the wishes, and LoadLens's own plan has ` +
        `${localAgainst} minutes. By wish: ${each.join("; ")}. Move the blocks that go against them.`,
    );
  }

  const isNearer = wishes !== null && against < localAgainst;
  const maximumPeak = isNearer ? wishes.maximumPeakMinutes : loadBalance.maximumPeakMinutes;
  const maximumSpread = isNearer ? Infinity : loadBalance.maximumSpreadMinutes;
  const { dailyFlexibleLoadSpreadMinutes: spread, peakDailyFlexibleMinutes: peak } = plan.metrics;
  if (peak <= maximumPeak && spread <= maximumSpread) return;
  const { eligibleDates } = loadBalance;
  const { dailyMinutes } = calculateLoadBalance(plan.blocks, timezone, eligibleDates);
  const dailySummary = eligibleDates.map((date) => `${date}=${dailyMinutes.get(date) ?? 0}`).join(", ");
  throw new PlanRejection(
    "balance",
    `Claude returned a skewed load distribution. Generated daily minutes: ${dailySummary}. ` +
      `Hard bounds require peak <= ${maximumPeak}${isNearer ? "" : ` and spread <= ${maximumSpread}`}; ` +
      `the rejected candidate has peak ${peak} and spread ${spread}. ` +
      (wishes && !isNearer
        ? "It is no nearer to the wishes than LoadLens's own plan, so they are no reason for a busier day. "
        : "") +
      "Move whole blocks off the peak date and recalculate all eligible dates before returning the complete schedule.",
  );
}

function validateAgainstBaseline(
  input: SchedulingInput,
  value: unknown,
  context: ClaudePlanningContext,
  baseline: Plan,
  week: DividedWeek,
): Plan {
  const answer = checkScheduleShape(value);
  const wishes = wishesInAnswer(answer, context);
  const placed = placedBlocks(answer, context).sort(
    (left, right) => Date.parse(left.startAt) - Date.parse(right.startAt),
  );
  assertBlocksFit(input, placed, week);

  const blocks: ScheduledTaskBlock[] = placed.map(({ endAt, startAt, taskId }, index) => ({
    id: `${taskId}-claude-${index + 1}`,
    taskId,
    startAt,
    endAt,
  }));
  const { unscheduled } = baseline;
  const plan: Plan = {
    id: `claude-proposal-${baseline.inputFingerprint}-${stableHash(JSON.stringify(blocks))}`,
    status: "proposed",
    generatedAt: input.settings.horizonStartAt,
    inputFingerprint: baseline.inputFingerprint,
    blocks,
    unscheduled,
    ...measurePlan(input, { blocks, unscheduled }, week),
    ...(wishes && { wishes }),
  };

  if (reserveConsumedMinutes(plan) > context.maximumReserveUseMinutes) {
    throw new PlanRejection("reserve", "Claude consumed more capacity reserve than the deterministic baseline");
  }
  assertWorthwhile(plan, baseline, context);
  if (
    context.previousPlanBlocks.length > 0 &&
    blockSignature(blocks) === blockSignature(context.previousPlanBlocks)
  ) {
    throw new PlanRejection("unchanged", "Claude returned the same schedule for an alternative request");
  }
  return plan;
}
