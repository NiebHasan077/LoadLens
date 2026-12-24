import { arrayOf, ContractError, object, string } from "./contract.ts";
import {
  buildPlan,
  buildSlots,
  calculateLoadBalance,
  measurePlan,
  reserveConsumedMinutes,
  workRhythmDistanceMinutes,
} from "./scheduler.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import {
  MAX_SPLIT_BLOCK_MINUTES,
  overlaps,
  SLOT_MINUTES,
  SLOT_MS,
  stableHash,
} from "./scheduling-helpers.ts";

export type ClaudeFreeWindow = {
  id: string;
  startAt: string;
  endAt: string;
  preferred: boolean;
};

export type ClaudePlanningContext = {
  timezone: string;
  horizonStartAt: string;
  horizonEndAt: string;
  capacityReservePercent: number;
  maximumReserveUseMinutes: number;
  workRhythm: "early-bird" | "flexible" | "night-owl";
  loadBalance: {
    eligibleDates: string[];
    targetAverageMinutes: number;
    maximumPeakMinutes: number;
    maximumSpreadMinutes: number;
  };
  dailyLimits: Array<{
    date: string;
    preferredFlexibleLimitMinutes: number;
    absoluteFlexibleLimitMinutes: number;
  }>;
  previousPlanBlocks: Array<{
    taskId: string;
    startAt: string;
    endAt: string;
  }>;
  freeWindows: ClaudeFreeWindow[];
  tasks: Array<{
    id: string;
    title: string;
    earliestStartAt: string;
    deadlineAt: string;
    priority: "must" | "should" | "could";
    targetScheduledMinutes: number;
    splittingAllowed: boolean;
    minimumBlockMinutes: number;
    maximumBlockMinutes: number;
    requiredBlocks: Array<{
      id: string;
      durationMinutes: number;
      candidateStartAts: string[];
      preferredCandidateStartAts: string[];
      workRhythmCandidateStartAts: string[];
    }>;
  }>;
};

/** What is wrong with an AI plan that LoadLens turns down, in a word that the log may hold. */
export type RejectionReason =
  | "shape"
  | "coverage"
  | "start"
  | "overlap"
  | "reserve"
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
 * `placedBlocks` rejects any start that is not one of them. The model gives no
 * reasons: `plan-comparison.ts` says what its plan changes, from facts.
 */
const CLAUDE_SCHEDULE_CONTRACT = object({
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
    const problem = error.path.startsWith("placements[")
      ? "an invalid placement"
      : "an unexpected schedule shape";
    throw new PlanRejection("shape", `Claude returned ${problem}: ${error.message}`);
  }
}

/** The block for each of the model's placements, with its task and length from the context. */
function placedBlocks(value: unknown, context: ClaudePlanningContext) {
  const output = checkScheduleShape(value);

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
    const startAt = new Date(start).toISOString();
    if (!requiredBlock.candidateStartAts.includes(startAt)) {
      throw new PlanRejection(
        "start",
        `Claude chose ${startAt} for ${requiredBlock.id}, which is not one of its candidateStartAts`,
      );
    }
    return {
      blockId: requiredBlock.id,
      taskId: requiredBlock.taskId,
      startAt,
      endAt: new Date(
        start + requiredBlock.durationMinutes * 60_000,
      ).toISOString(),
    };
  });
}

/** The input's week in quarter hours, which one request needs more than once. */
type DividedWeek = ReturnType<typeof buildSlots>;
type FreeSlot = DividedWeek["slots"][number];

function buildFreeWindows(slots: FreeSlot[]): ClaudeFreeWindow[] {
  const windows: Array<FreeSlot & { lastEnd: number }> = [];
  slots.forEach((slot) => {
    const previous = windows.at(-1);
    if (
      previous &&
      previous.lastEnd === slot.start &&
      previous.dayKey === slot.dayKey &&
      previous.preferred === slot.preferred
    ) {
      previous.lastEnd = slot.end;
      return;
    }
    windows.push({ ...slot, lastEnd: slot.end });
  });
  return windows.map((window, index) => ({
    id: `free-${index + 1}`,
    startAt: new Date(window.start).toISOString(),
    endAt: new Date(window.lastEnd).toISOString(),
    preferred: window.preferred,
  }));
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

type PlanningContextOptions = {
  previousPlanBlocks?: Array<{
    taskId: string;
    startAt: string;
    endAt: string;
  }>;
};

export function buildClaudePlanningContext(
  input: SchedulingInput,
  options: PlanningContextOptions = {},
): ClaudePlanningContext {
  return planningContextFromBaseline(input, buildPlan(input), options, buildSlots(input));
}

function planningContextFromBaseline(
  input: SchedulingInput,
  baseline: Plan,
  options: PlanningContextOptions,
  { days, slots }: DividedWeek,
): ClaudePlanningContext {
  const freeSlots = slots.filter(({ occupied }) => !occupied);
  const unscheduled = new Map(
    baseline.unscheduled.map((item) => [item.taskId, item.remainingMinutes]),
  );
  const durationsByTask = new Map<string, number[]>();
  baseline.blocks.forEach((block) => {
    const duration = (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000;
    const durations = durationsByTask.get(block.taskId) ?? [];
    durations.push(duration);
    durationsByTask.set(block.taskId, durations);
  });
  const freeSlotByStart = new Map(freeSlots.map((slot) => [slot.start, slot]));
  const candidateStartOptions = (
    earliestStartAt: string,
    deadlineAt: string,
    durationMinutes: number,
  ) => {
    const earliest = Date.parse(earliestStartAt);
    const deadline = Date.parse(deadlineAt);
    const durationSlots = durationMinutes / SLOT_MINUTES;
    const candidates = freeSlots.flatMap((slot) => {
      if (slot.start < earliest || slot.start + durationMinutes * 60_000 > deadline) {
        return [];
      }
      let preferred = true;
      for (let offset = 0; offset < durationSlots; offset += 1) {
        const candidateSlot = freeSlotByStart.get(slot.start + offset * SLOT_MS);
        if (!candidateSlot) return [];
        if (!candidateSlot.preferred) preferred = false;
      }
      return [{ startAt: new Date(slot.start).toISOString(), preferred }];
    });
    return {
      candidateStartAts: candidates.map((candidate) => candidate.startAt),
      preferredCandidateStartAts: candidates
        .filter((candidate) => candidate.preferred)
        .map((candidate) => candidate.startAt),
      workRhythmCandidateStartAts: candidates
        .filter(
          (candidate) =>
            workRhythmDistanceMinutes(
              Date.parse(candidate.startAt),
              durationMinutes,
              input.settings.timezone,
              input.settings.workRhythm ?? "flexible",
            ) === 0,
        )
        .map((candidate) => candidate.startAt),
    };
  };
  return {
    timezone: input.settings.timezone,
    horizonStartAt: input.settings.horizonStartAt,
    horizonEndAt: input.settings.horizonEndAt,
    capacityReservePercent: input.settings.capacityReservePercent,
    maximumReserveUseMinutes: reserveConsumedMinutes(baseline),
    workRhythm: input.settings.workRhythm ?? "flexible",
    loadBalance: {
      eligibleDates: [...days.keys()],
      targetAverageMinutes: baseline.metrics.dailyFlexibleAverageMinutes,
      maximumPeakMinutes: baseline.metrics.peakDailyFlexibleMinutes,
      maximumSpreadMinutes: baseline.metrics.dailyFlexibleLoadSpreadMinutes,
    },
    dailyLimits: [...days].map(([date, { freeSlots: free, usableSlots }]) => ({
      date,
      preferredFlexibleLimitMinutes: usableSlots * SLOT_MINUTES,
      absoluteFlexibleLimitMinutes: free * SLOT_MINUTES,
    })),
    previousPlanBlocks: options.previousPlanBlocks ?? [],
    freeWindows: buildFreeWindows(freeSlots),
    tasks: input.tasks.map((task) => {
      const targetScheduledMinutes =
        task.estimatedMinutes - (unscheduled.get(task.id) ?? 0);
      const minimumBlockMinutes = task.splitting.allowed
        ? task.splitting.minimumBlockMinutes
        : task.estimatedMinutes;
      const maximumBlockMinutes = task.splitting.allowed
        ? MAX_SPLIT_BLOCK_MINUTES
        : task.estimatedMinutes;
      return {
        id: task.id,
        title: task.title,
        earliestStartAt: task.earliestStartAt,
        deadlineAt: task.deadlineAt,
        priority: task.priority,
        targetScheduledMinutes,
        splittingAllowed: task.splitting.allowed,
        minimumBlockMinutes,
        maximumBlockMinutes,
        requiredBlocks: [...(durationsByTask.get(task.id) ?? [])]
          .sort((left, right) => right - left)
          .map((durationMinutes, index) => {
            const startOptions = candidateStartOptions(
              task.earliestStartAt,
              task.deadlineAt,
              durationMinutes,
            );
            return {
              id: `${task.id}-block-${index + 1}`,
              durationMinutes,
              ...startOptions,
            };
          }),
      };
    }),
  };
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
      throw new PlanRejection(
        "overlap",
        `Overlapping placements: ${previous.blockId} (${previous.startAt}–${previous.endAt}) and ${block.blockId} (${block.startAt}–${block.endAt}). Choose a different supplied candidateStartAt for at least one of these block IDs.`,
      );
    }
  });
}

function validateAgainstBaseline(
  input: SchedulingInput,
  value: unknown,
  context: ClaudePlanningContext,
  baseline: Plan,
  week: DividedWeek,
): Plan {
  const placed = placedBlocks(value, context).sort(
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
  };

  if (reserveConsumedMinutes(plan) > context.maximumReserveUseMinutes) {
    throw new PlanRejection("reserve", "Claude consumed more capacity reserve than the deterministic baseline");
  }
  const { maximumPeakMinutes, maximumSpreadMinutes, eligibleDates } = context.loadBalance;
  const { dailyFlexibleLoadSpreadMinutes: spread, peakDailyFlexibleMinutes: peak } = plan.metrics;
  if (peak > maximumPeakMinutes || spread > maximumSpreadMinutes) {
    const { dailyMinutes } = calculateLoadBalance(blocks, input.settings.timezone, eligibleDates);
    const dailySummary = eligibleDates.map((date) => `${date}=${dailyMinutes.get(date) ?? 0}`).join(", ");
    throw new PlanRejection(
      "balance",
      `Claude returned a skewed load distribution. Generated daily minutes: ${dailySummary}. ` +
        `Hard bounds require peak <= ${maximumPeakMinutes} and spread <= ${maximumSpreadMinutes}; ` +
        `the rejected candidate has peak ${peak} and spread ${spread}. ` +
        "Move whole blocks off the peak date and recalculate all eligible dates before returning the complete schedule.",
    );
  }
  if (
    context.previousPlanBlocks.length > 0 &&
    blockSignature(blocks) === blockSignature(context.previousPlanBlocks)
  ) {
    throw new PlanRejection("unchanged", "Claude returned the same schedule for an alternative request");
  }
  return plan;
}
