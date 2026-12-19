import {
  buildPlan,
  calculateLoadBalance,
  workRhythmDistanceMinutes,
} from "./scheduler.ts";
import type {
  FeasibilityState,
  Plan,
  PlanIssue,
  ScheduledTaskBlock,
  SchedulingInput,
} from "./types.ts";

const SLOT_MINUTES = 15;
const SLOT_MS = SLOT_MINUTES * 60 * 1000;
const MAX_SPLIT_BLOCK_MINUTES = 120;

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

export type ClaudeScheduleNarrative = {
  headline: string;
  summary: string;
  whyThisPlan: string[];
  tradeoffs: string[];
  nextStep: string;
};

export type ClaudeScheduleOutput = ClaudeScheduleNarrative & {
  blocks: Array<{
    blockId: string;
    taskId: string;
    startAt: string;
    endAt: string;
  }>;
};

export type ClaudeScheduleQuality = {
  score: number;
  valid: true;
  scheduledMinutes: number;
  blockCount: number;
  reserveConsumedMinutes: number;
  softPreferenceViolations: number;
  baselineBlockCount: number;
  baselineSoftPreferenceViolations: number;
  peakDailyFlexibleMinutes: number;
  dailyFlexibleLoadSpreadMinutes: number;
  workRhythmViolations: number;
};

export type ValidatedClaudeSchedule = {
  plan: Plan;
  explanation: ClaudeScheduleNarrative;
  quality: ClaudeScheduleQuality;
};

/**
 * The schedule output format, the same for every request, so the provider
 * compiles it once and can cache it (S1). The block IDs and each block's legal
 * start times travel in the prompt's planning context instead, and
 * parseClaudeScheduleOutput rejects any start that is not one of them.
 */
export const CLAUDE_SCHEDULE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    placements: {
      type: "array",
      description: "One entry for every required block ID in the planning context, each exactly once.",
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          blockId: {
            type: "string",
            description: "A required block ID from the planning context.",
          },
          startAt: {
            type: "string",
            description: "One of that block's candidateStartAts, copied exactly.",
          },
        },
        required: ["blockId", "startAt"],
      },
    },
    headline: { type: "string" },
    summary: { type: "string" },
    whyThisPlan: {
      type: "array",
      items: { type: "string" },
      description: "Return two or three concise reasons grounded in the proposed blocks and supplied constraints.",
    },
    tradeoffs: {
      type: "array",
      items: { type: "string" },
      description: "Return no more than three material tradeoffs, or an empty array.",
    },
    nextStep: { type: "string" },
  },
  required: ["placements", "headline", "summary", "whyThisPlan", "tradeoffs", "nextStep"],
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]) {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index]);
}

function boundedText(
  value: unknown,
  minimum: number,
  maximum: number,
): value is string {
  return typeof value === "string" &&
    value.trim().length >= minimum &&
    value.length <= maximum;
}

function parseTextArray(
  value: unknown,
  minimumItems: number,
  maximumItems: number,
  label: string,
) {
  if (
    !Array.isArray(value) ||
    value.length < minimumItems ||
    value.length > maximumItems ||
    !value.every((item) => boundedText(item, 8, 500))
  ) {
    const count = Array.isArray(value) ? value.length : "non-array";
    throw new Error(
      `Invalid ${label}: received ${count}; expected ${minimumItems}-${maximumItems} items of 8-500 characters`,
    );
  }
  return value.map((item) => (item as string).trim());
}

export function parseClaudeScheduleOutput(
  value: unknown,
  context: ClaudePlanningContext,
): ClaudeScheduleOutput {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, [
      "placements",
      "headline",
      "summary",
      "whyThisPlan",
      "tradeoffs",
      "nextStep",
    ]) ||
    !Array.isArray(value.placements)
  ) {
    throw new Error("Claude returned an unexpected schedule shape");
  }

  const requiredBlocks = context.tasks.flatMap((task) =>
    task.requiredBlocks.map((block) => ({
      ...block,
      taskId: task.id,
    }))
  );
  const placements = new Map<string, Record<string, unknown>>();
  value.placements.forEach((placement: unknown) => {
    const blockId = isRecord(placement) ? placement.blockId : undefined;
    if (typeof blockId !== "string" || !isRecord(placement)) {
      throw new Error("Claude returned a placement without a block ID");
    }
    if (placements.has(blockId)) {
      throw new Error("Claude did not place every required block exactly once");
    }
    placements.set(blockId, placement);
  });
  if (
    placements.size !== requiredBlocks.length ||
    !requiredBlocks.every((block) => placements.has(block.id))
  ) {
    throw new Error("Claude did not place every required block exactly once");
  }
  const blocks = requiredBlocks.map((requiredBlock) => {
    const placement = placements.get(requiredBlock.id);
    if (
      !placement ||
      !hasExactKeys(placement, ["blockId", "startAt"]) ||
      typeof placement.startAt !== "string" ||
      !Number.isFinite(Date.parse(placement.startAt))
    ) {
      throw new Error(`Claude returned an invalid placement for ${requiredBlock.id}`);
    }
    const start = Date.parse(placement.startAt);
    const startAt = new Date(start).toISOString();
    if (!requiredBlock.candidateStartAts.includes(startAt)) {
      throw new Error(
        `Claude chose ${placement.startAt} for ${requiredBlock.id}, which is not one of its candidateStartAts`,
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

  if (!boundedText(value.headline, 3, 180)) throw new Error("Invalid schedule headline");
  if (!boundedText(value.summary, 12, 900)) throw new Error("Invalid schedule summary");
  if (!boundedText(value.nextStep, 8, 500)) throw new Error("Invalid schedule next step");

  const whyThisPlan = parseTextArray(value.whyThisPlan, 2, 3, "plan reasons");
  const tradeoffs = parseTextArray(value.tradeoffs, 0, 3, "tradeoffs");
  const evidenceBoundedText = [value.summary, ...whyThisPlan, ...tradeoffs].join(" ");
  if (
    /\d{4}-\d{2}-\d{2}T|\b(one|two|three|both|first|second|third|initial|final)\b/i.test(
      evidenceBoundedText,
    )
  ) {
    throw new Error(
      "Claude explanation used a raw timestamp or unsupported block/session quantifier",
    );
  }

  return {
    blocks,
    headline: value.headline.trim(),
    summary: value.summary.trim(),
    whyThisPlan,
    tradeoffs,
    nextStep: value.nextStep.trim(),
  };
}

function overlaps(startA: number, endA: number, startB: number, endB: number) {
  return startA < endB && startB < endA;
}

function localDayKey(value: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function candidateHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

type FreeSlot = {
  start: number;
  end: number;
  day: string;
  preferred: boolean;
};

function buildFreeSlots(input: SchedulingInput) {
  const allowed = input.availability.filter((window) => window.preference === "allowed");
  const preferred = input.availability.filter((window) => window.preference === "preferred");
  const slots = new Map<number, FreeSlot>();
  const horizonStart = Date.parse(input.settings.horizonStartAt);
  const horizonEnd = Date.parse(input.settings.horizonEndAt);

  allowed.forEach((window) => {
    const windowStart = Date.parse(window.startAt);
    const windowEnd = Date.parse(window.endAt);
    const start = Math.ceil(Math.max(windowStart, horizonStart) / SLOT_MS) * SLOT_MS;
    const endAt = Math.min(windowEnd, horizonEnd);
    for (let cursor = start; cursor + SLOT_MS <= endAt; cursor += SLOT_MS) {
      const end = cursor + SLOT_MS;
      const occupied = input.fixedEvents.some((event) =>
        overlaps(cursor, end, Date.parse(event.startAt), Date.parse(event.endAt)),
      );
      if (occupied) continue;
      slots.set(cursor, {
        start: cursor,
        end,
        day: localDayKey(cursor, input.settings.timezone),
        preferred: preferred.some(
          (candidate) =>
            cursor >= Date.parse(candidate.startAt) &&
            end <= Date.parse(candidate.endAt),
        ),
      });
    }
  });

  return [...slots.values()].sort((left, right) => left.start - right.start);
}

function buildFreeWindows(slots: FreeSlot[]): ClaudeFreeWindow[] {
  const windows: Array<FreeSlot & { lastEnd: number }> = [];
  slots.forEach((slot) => {
    const previous = windows.at(-1);
    if (
      previous &&
      previous.lastEnd === slot.start &&
      previous.day === slot.day &&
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

function reserveConsumedMinutes(plan: Plan) {
  return plan.issues.find((issue) => issue.code === "capacity-reserve-consumed")?.minutes ?? 0;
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
  return planningContextFromBaseline(input, buildPlan(input), options);
}

function planningContextFromBaseline(
  input: SchedulingInput,
  baseline: Plan,
  options: PlanningContextOptions,
): ClaudePlanningContext {
  const freeSlots = buildFreeSlots(input);
  const freeByDay = new Map<string, number>();
  freeSlots.forEach((slot) => freeByDay.set(slot.day, (freeByDay.get(slot.day) ?? 0) + 1));
  const unscheduled = new Map(
    baseline.unscheduled.map((item) => [item.taskId, item.remainingMinutes]),
  );
  const eligibleDates = [...freeByDay.keys()];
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
      eligibleDates,
      targetAverageMinutes: baseline.metrics.dailyFlexibleAverageMinutes,
      maximumPeakMinutes: baseline.metrics.peakDailyFlexibleMinutes,
      maximumSpreadMinutes: baseline.metrics.dailyFlexibleLoadSpreadMinutes,
    },
    dailyLimits: [...freeByDay.entries()].map(([date, freeSlotCount]) => {
      const reserveSlots = Math.ceil(
        freeSlotCount * (input.settings.capacityReservePercent / 100),
      );
      return {
        date,
        preferredFlexibleLimitMinutes: (freeSlotCount - reserveSlots) * SLOT_MINUTES,
        absoluteFlexibleLimitMinutes: freeSlotCount * SLOT_MINUTES,
      };
    }),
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

function countBlocksByDay(blocks: Array<{ startAt: string; endAt: string }>, timezone: string) {
  const totals = new Map<string, number>();
  blocks.forEach((block) => {
    const day = localDayKey(Date.parse(block.startAt), timezone);
    const minutes = (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60000;
    totals.set(day, (totals.get(day) ?? 0) + minutes);
  });
  return totals;
}

export type PreparedClaudeSchedule =
  | { feasible: false; baseline: Plan }
  | {
      feasible: true;
      baseline: Plan;
      context: ClaudePlanningContext;
      validate: (value: unknown) => ValidatedClaudeSchedule;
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
  const context = planningContextFromBaseline(input, baseline, options);
  return {
    feasible: true,
    baseline,
    context,
    validate: (value) => validateAgainstBaseline(input, value, context, baseline),
  };
}

export function validateClaudeSchedule(
  input: SchedulingInput,
  value: unknown,
  suppliedContext?: ClaudePlanningContext,
): ValidatedClaudeSchedule {
  const baseline = buildPlan(input);
  return validateAgainstBaseline(
    input,
    value,
    suppliedContext ?? planningContextFromBaseline(input, baseline, {}),
    baseline,
  );
}

function validateAgainstBaseline(
  input: SchedulingInput,
  value: unknown,
  context: ClaudePlanningContext,
  baseline: Plan,
): ValidatedClaudeSchedule {
  if (!mustWorkFits(baseline)) {
    throw new Error(
      "Claude cannot generate a complete proposal while must-do work remains unscheduled",
    );
  }
  const output = parseClaudeScheduleOutput(value, context);
  const taskById = new Map(input.tasks.map((task) => [task.id, task]));
  const targetById = new Map(
    context.tasks.map((task) => [task.id, task.targetScheduledMinutes]),
  );
  const freeSlots = buildFreeSlots(input);
  const freeSlotByStart = new Map(freeSlots.map((slot) => [slot.start, slot]));
  const sorted = [...output.blocks].sort(
    (left, right) => Date.parse(left.startAt) - Date.parse(right.startAt),
  );

  const scheduledByTask = new Map<string, number>();
  const blockCountByTask = new Map<string, number>();
  let softPreferenceViolations = 0;

  sorted.forEach((block, index) => {
    const task = taskById.get(block.taskId);
    if (!task) throw new Error(`Unknown task in Claude candidate: ${block.taskId}`);
    const start = Date.parse(block.startAt);
    const end = Date.parse(block.endAt);
    if (
      start >= end ||
      start % SLOT_MS !== 0 ||
      end % SLOT_MS !== 0 ||
      start < Date.parse(task.earliestStartAt) ||
      end > Date.parse(task.deadlineAt)
    ) {
      throw new Error(`Claude placed ${task.id} outside its valid scheduling window`);
    }
    const duration = (end - start) / 60000;
    if (
      task.splitting.allowed &&
      (duration < task.splitting.minimumBlockMinutes || duration > MAX_SPLIT_BLOCK_MINUTES)
    ) {
      throw new Error(
        `Claude used a ${duration}-minute block for ${task.id}; every block must be ${task.splitting.minimumBlockMinutes}-${MAX_SPLIT_BLOCK_MINUTES} minutes`,
      );
    }
    if (!task.splitting.allowed && duration !== task.estimatedMinutes) {
      throw new Error(`Claude split an unsplittable task: ${task.id}`);
    }

    let blockPreferred = true;
    for (let cursor = start; cursor < end; cursor += SLOT_MS) {
      const freeSlot = freeSlotByStart.get(cursor);
      if (!freeSlot) throw new Error(`Claude used unavailable time for ${task.id}`);
      if (!freeSlot.preferred) blockPreferred = false;
    }
    if (!blockPreferred) softPreferenceViolations += 1;

    const previous = sorted[index - 1];
    if (
      previous &&
      overlaps(
        start,
        end,
        Date.parse(previous.startAt),
        Date.parse(previous.endAt),
      )
    ) {
      throw new Error(
        `Overlapping placements: ${previous.blockId} (${previous.startAt}–${previous.endAt}) and ${block.blockId} (${block.startAt}–${block.endAt}). Choose a different supplied candidateStartAt for at least one of these block IDs.`,
      );
    }
    scheduledByTask.set(block.taskId, (scheduledByTask.get(block.taskId) ?? 0) + duration);
    blockCountByTask.set(block.taskId, (blockCountByTask.get(block.taskId) ?? 0) + 1);
  });

  input.tasks.forEach((task) => {
    const scheduled = scheduledByTask.get(task.id) ?? 0;
    const target = targetById.get(task.id) ?? 0;
    if (scheduled !== target) {
      throw new Error(`Claude scheduled ${scheduled} of ${target} required minutes for ${task.id}`);
    }
    const count = blockCountByTask.get(task.id) ?? 0;
    if (!task.splitting.allowed && target > 0 && count !== 1) {
      throw new Error(`Claude returned multiple blocks for unsplittable task ${task.id}`);
    }
  });

  const dailyTotals = countBlocksByDay(sorted, input.settings.timezone);
  const dailyLimitByDate = new Map(context.dailyLimits.map((day) => [day.date, day]));
  let reserveUsed = 0;
  dailyTotals.forEach((minutes, date) => {
    const limit = dailyLimitByDate.get(date);
    if (!limit || minutes > limit.absoluteFlexibleLimitMinutes) {
      throw new Error(`Claude exceeded available capacity on ${date}`);
    }
    reserveUsed += Math.max(0, minutes - limit.preferredFlexibleLimitMinutes);
  });
  if (reserveUsed > context.maximumReserveUseMinutes) {
    throw new Error("Claude consumed more capacity reserve than the deterministic baseline");
  }
  const loadBalance = calculateLoadBalance(
    sorted,
    input.settings.timezone,
    context.loadBalance.eligibleDates,
  );
  if (
    loadBalance.peakDailyFlexibleMinutes >
      context.loadBalance.maximumPeakMinutes ||
    loadBalance.dailyFlexibleLoadSpreadMinutes >
      context.loadBalance.maximumSpreadMinutes
  ) {
    const dailySummary = context.loadBalance.eligibleDates
      .map((date) => `${date}=${dailyTotals.get(date) ?? 0}`)
      .join(", ");
    throw new Error(
      `Claude returned a skewed load distribution. Generated daily minutes: ${dailySummary}. ` +
        `Hard bounds require peak <= ${context.loadBalance.maximumPeakMinutes} and spread <= ${context.loadBalance.maximumSpreadMinutes}; ` +
        `the rejected candidate has peak ${loadBalance.peakDailyFlexibleMinutes} and spread ${loadBalance.dailyFlexibleLoadSpreadMinutes}. ` +
        "Move whole blocks off the peak date and recalculate all eligible dates before returning the complete schedule.",
    );
  }
  if (
    context.previousPlanBlocks.length > 0 &&
    blockSignature(sorted) === blockSignature(context.previousPlanBlocks)
  ) {
    throw new Error("Claude returned the same schedule for an alternative request");
  }

  const blocks: ScheduledTaskBlock[] = sorted.map((block, index) => ({
    id: `${block.taskId}-claude-${index + 1}`,
    taskId: block.taskId,
    startAt: new Date(Date.parse(block.startAt)).toISOString(),
    endAt: new Date(Date.parse(block.endAt)).toISOString(),
  }));
  const workRhythmViolations = context.workRhythm === "flexible"
    ? 0
    : blocks.filter(
        (block) =>
          workRhythmDistanceMinutes(
            Date.parse(block.startAt),
            (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000,
            input.settings.timezone,
            context.workRhythm,
          ) > 0,
      ).length;
  const issues: PlanIssue[] = baseline.issues.filter(
    (issue) =>
      issue.code === "fixed-event-overlap" ||
      issue.code === "must-work-unscheduled" ||
      issue.code === "should-work-unscheduled",
  );
  if (reserveUsed > 0) {
    issues.push({
      code: "capacity-reserve-consumed",
      severity: "warning",
      relatedIds: [],
      minutes: reserveUsed,
    });
  }
  if (softPreferenceViolations > 0 || workRhythmViolations > 0) {
    const availabilityPreferenceBlockIds = blocks
      .filter((block) => {
        for (
          let cursor = Date.parse(block.startAt);
          cursor < Date.parse(block.endAt);
          cursor += SLOT_MS
        ) {
          if (!freeSlotByStart.get(cursor)?.preferred) return true;
        }
        return false;
      })
      .map((block) => block.id);
    const workRhythmBlockIds = context.workRhythm === "flexible"
      ? []
      : blocks
          .filter((block) =>
            workRhythmDistanceMinutes(
              Date.parse(block.startAt),
              (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000,
              input.settings.timezone,
              context.workRhythm,
            ) > 0
          )
          .map((block) => block.id);
    issues.push({
      code: "soft-preference-violated",
      severity: "warning",
      relatedIds: [...new Set([
        ...availabilityPreferenceBlockIds,
        ...workRhythmBlockIds,
      ])],
    });
  }

  let feasibility: FeasibilityState = "feasible";
  if (issues.some((issue) => issue.severity === "error")) feasibility = "infeasible";
  else if (issues.some((issue) => issue.severity === "warning")) feasibility = "at-risk";

  const plan: Plan = {
    id: `claude-proposal-${baseline.inputFingerprint}-${candidateHash(JSON.stringify(blocks))}`,
    status: "proposed",
    generatedAt: input.settings.horizonStartAt,
    inputFingerprint: baseline.inputFingerprint,
    blocks,
    unscheduled: baseline.unscheduled,
    feasibility,
    metrics: {
      ...baseline.metrics,
      scheduledMinutes: blocks.reduce(
        (total, block) =>
          total + (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60000,
        0,
      ),
      softPreferenceViolations,
      peakDailyFlexibleMinutes: loadBalance.peakDailyFlexibleMinutes,
      dailyFlexibleLoadSpreadMinutes:
        loadBalance.dailyFlexibleLoadSpreadMinutes,
      dailyFlexibleAverageMinutes: loadBalance.dailyFlexibleAverageMinutes,
      activeFlexibleDays: loadBalance.activeFlexibleDays,
      workRhythmViolations,
    },
    issues,
  };

  const explanationKeywords = `${output.summary} ${output.whyThisPlan.join(" ")} ${output.tradeoffs.join(" ")}`.toLowerCase();
  const groundedExplanation = ["priority", "deadline", "reserve", "preference", "capacity", "required"]
    .filter((keyword) => explanationKeywords.includes(keyword)).length;
  const fragmentationPenalty = Math.max(0, blocks.length - baseline.blocks.length) * 2;
  const score = Math.max(
    0,
    Math.min(
      100,
      82 +
        Math.min(8, groundedExplanation * 2) +
        Math.max(0, baseline.metrics.softPreferenceViolations - softPreferenceViolations) * 3 +
        (reserveUsed <= reserveConsumedMinutes(baseline) ? 5 : 0) -
        fragmentationPenalty,
    ),
  );

  return {
    plan,
    explanation: {
      headline: output.headline,
      summary: output.summary,
      whyThisPlan: output.whyThisPlan,
      tradeoffs: output.tradeoffs,
      nextStep: output.nextStep,
    },
    quality: {
      score,
      valid: true,
      scheduledMinutes: plan.metrics.scheduledMinutes,
      blockCount: blocks.length,
      reserveConsumedMinutes: reserveUsed,
      softPreferenceViolations,
      baselineBlockCount: baseline.blocks.length,
      baselineSoftPreferenceViolations: baseline.metrics.softPreferenceViolations,
      peakDailyFlexibleMinutes: loadBalance.peakDailyFlexibleMinutes,
      dailyFlexibleLoadSpreadMinutes:
        loadBalance.dailyFlexibleLoadSpreadMinutes,
      workRhythmViolations,
    },
  };
}
