import { dayName } from "./calendar-display.ts";
import {
  buildPlan,
  buildSlots,
  calculateLoadBalance,
  reserveConsumedMinutes,
  workRhythmDistanceMinutes,
  type DividedWeek,
} from "./scheduler.ts";
import { MAX_SPLIT_BLOCK_MINUTES, SLOT_MINUTES, SLOT_MS } from "./scheduling-helpers.ts";
import type { Plan, PlanningSettings, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { BUSIER_DAY_MINUTES, LIGHT_DAY_MINUTES } from "./wishes.ts";
import { addDays, localDate, toZonedIso } from "./zoned-time.ts";

// What a model reads to plan a week: the work, cut into blocks, with the starts
// that each block may have, and the bounds that its plan is held to. What it
// answers is in `claude-schedule.ts`.

export type ClaudeFreeWindow = {
  id: string;
  startAt: string;
  endAt: string;
  preferred: boolean;
};

/** What the model reads. All of its times are local, as the student's wishes are. */
export type ClaudePlanningContext = {
  timezone: string;
  horizonStartAt: string;
  horizonEndAt: string;
  capacityReservePercent: number;
  maximumReserveUseMinutes: number;
  workRhythm: "early-bird" | "flexible" | "night-owl";
  loadBalance: {
    eligibleDates: string[];
    /** Work of these dates that has started. It stays, and counts in the load of its date. */
    startedMinutes: Array<{ date: string; minutes: number }>;
    targetAverageMinutes: number;
    maximumPeakMinutes: number;
    maximumSpreadMinutes: number;
  };
  dailyLimits: Array<{
    date: string;
    preferredFlexibleLimitMinutes: number;
    absoluteFlexibleLimitMinutes: number;
  }>;
  /** What the student would like of this plan, or null when they wrote nothing. */
  wishes: {
    inWords: string;
    /** The days that are left to plan, also those without free time. */
    days: Array<{ name: string; date: string }>;
    lightDayMinutes: number;
    /** How busy a day may get in a plan that is nearer to the wishes than the local plan. */
    maximumPeakMinutes: number;
  } | null;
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

type FreeSlot = DividedWeek["slots"][number];

function buildFreeWindows(slots: FreeSlot[], timeZone: string): ClaudeFreeWindow[] {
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
    startAt: window.startAt,
    endAt: toZonedIso(window.lastEnd, timeZone),
    preferred: window.preferred,
  }));
}

export type PlanningContextOptions = {
  previousPlanBlocks?: Array<{
    taskId: string;
    startAt: string;
    endAt: string;
  }>;
  /** The blocks that had started when the week was divided. The input holds only what is left. */
  started?: ScheduledTaskBlock[];
  /** What the student wrote about the plan they would like. */
  wishes?: string;
};

function wishesToRead(
  words: string,
  { horizonEndAt, horizonStartAt, timezone }: PlanningSettings,
  localPeakMinutes: number,
): ClaudePlanningContext["wishes"] {
  const inWords = words.trim();
  if (!inWords) return null;
  const days = [];
  const last = localDate(horizonEndAt, timezone);
  for (let date = localDate(horizonStartAt, timezone); date <= last; date = addDays(date, 1)) {
    days.push({ name: dayName(date), date });
  }
  return {
    inWords,
    days,
    lightDayMinutes: LIGHT_DAY_MINUTES,
    maximumPeakMinutes: localPeakMinutes + BUSIER_DAY_MINUTES,
  };
}

export function buildClaudePlanningContext(
  input: SchedulingInput,
  options: PlanningContextOptions = {},
): ClaudePlanningContext {
  return planningContextFromBaseline(input, buildPlan(input, options.started), options, buildSlots(input));
}

export function planningContextFromBaseline(
  input: SchedulingInput,
  baseline: Plan,
  { previousPlanBlocks = [], started = [], wishes = "" }: PlanningContextOptions,
  { days, slots }: DividedWeek,
): ClaudePlanningContext {
  const { timezone } = input.settings;
  const eligibleDates = [...days.keys()];
  const loadOf = (blocks: ScheduledTaskBlock[]) => calculateLoadBalance(blocks, timezone, eligibleDates);
  const balance = loadOf([...started, ...baseline.blocks]);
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
      return [{ startAt: slot.startAt, preferred }];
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
              timezone,
              input.settings.workRhythm ?? "flexible",
            ) === 0,
        )
        .map((candidate) => candidate.startAt),
    };
  };
  return {
    timezone,
    horizonStartAt: input.settings.horizonStartAt,
    horizonEndAt: input.settings.horizonEndAt,
    capacityReservePercent: input.settings.capacityReservePercent,
    maximumReserveUseMinutes: reserveConsumedMinutes(baseline),
    workRhythm: input.settings.workRhythm ?? "flexible",
    loadBalance: {
      eligibleDates,
      startedMinutes: [...loadOf(started).dailyMinutes]
        .flatMap(([date, minutes]) => minutes > 0 ? [{ date, minutes }] : []),
      targetAverageMinutes: balance.dailyFlexibleAverageMinutes,
      maximumPeakMinutes: balance.peakDailyFlexibleMinutes,
      maximumSpreadMinutes: balance.dailyFlexibleLoadSpreadMinutes,
    },
    dailyLimits: [...days].map(([date, { freeSlots: free, usableSlots }]) => ({
      date,
      preferredFlexibleLimitMinutes: usableSlots * SLOT_MINUTES,
      absoluteFlexibleLimitMinutes: free * SLOT_MINUTES,
    })),
    wishes: wishesToRead(wishes, input.settings, balance.peakDailyFlexibleMinutes),
    previousPlanBlocks: previousPlanBlocks.map(({ endAt, startAt, taskId }) => ({
      taskId,
      startAt: toZonedIso(startAt, timezone),
      endAt: toZonedIso(endAt, timezone),
    })),
    freeWindows: buildFreeWindows(freeSlots, timezone),
    tasks: input.tasks.map((task) => {
      const targetScheduledMinutes =
        task.estimatedMinutes - (unscheduled.get(task.id) ?? 0);
      const durations = durationsByTask.get(task.id) ?? [];
      const minimumBlockMinutes = task.splitting.allowed
        ? Math.min(task.splitting.minimumBlockMinutes, ...durations)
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
        requiredBlocks: [...durations]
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
