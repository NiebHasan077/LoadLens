import type {
  AvailabilityWindow,
  FeasibilityState,
  FixedEvent,
  FlexibleTask,
  Plan,
  PlanIssue,
  Priority,
  ScheduledTaskBlock,
  SchedulingInput,
  UnscheduledReason,
  UnscheduledWork,
  WorkRhythm,
} from "./types.ts";

const SLOT_MINUTES = 15;
const SLOT_MS = SLOT_MINUTES * 60 * 1000;
const MAX_SPLIT_BLOCK_MINUTES = 120;

type WorkingSlot = {
  start: number;
  end: number;
  dayKey: string;
  preferred: boolean;
  occupied: boolean;
};

type DayCapacity = {
  freeSlots: number;
  usableSlots: number;
  scheduledSlots: number;
};

type PlacementState = {
  slots: WorkingSlot[];
  days: Map<string, DayCapacity>;
  blocks: ScheduledTaskBlock[];
};

const priorityRank: Record<Priority, number> = {
  must: 0,
  should: 1,
  could: 2,
};

function toMs(value: string) {
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error(`Invalid timestamp: ${value}`);
  return result;
}

function toIso(value: number) {
  return new Date(value).toISOString();
}

function roundUpToSlot(value: number) {
  return Math.ceil(value / SLOT_MS) * SLOT_MS;
}

function overlaps(
  startA: number,
  endA: number,
  startB: number,
  endB: number,
) {
  return startA < endB && startB < endA;
}

function dayKey(value: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((item) => item.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function localMinuteOfDay(value: number, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((item) => item.type === type)?.value ?? 0);
  return part("hour") * 60 + part("minute");
}

export function workRhythmDistanceMinutes(
  start: number,
  durationMinutes: number,
  timezone: string,
  workRhythm: WorkRhythm,
) {
  if (workRhythm === "flexible") return 0;
  const midpoint = localMinuteOfDay(
    start + durationMinutes * 30_000,
    timezone,
  );
  const [windowStart, windowEnd] = workRhythm === "early-bird"
    ? [7 * 60, 12 * 60]
    : [18 * 60, 23 * 60];
  if (midpoint >= windowStart && midpoint <= windowEnd) return 0;
  return Math.min(
    Math.abs(midpoint - windowStart),
    Math.abs(midpoint - windowEnd),
  );
}

export function calculateLoadBalance(
  blocks: Array<{ startAt: string; endAt: string }>,
  timezone: string,
  eligibleDates: string[],
) {
  const dailyMinutes = new Map(eligibleDates.map((date) => [date, 0]));
  blocks.forEach((block) => {
    const date = dayKey(toMs(block.startAt), timezone);
    const minutes = (toMs(block.endAt) - toMs(block.startAt)) / 60_000;
    dailyMinutes.set(date, (dailyMinutes.get(date) ?? 0) + minutes);
  });
  const values = [...dailyMinutes.values()];
  const totalMinutes = values.reduce((total, minutes) => total + minutes, 0);
  const peakDailyFlexibleMinutes = values.length ? Math.max(...values) : 0;
  const minimumDailyFlexibleMinutes = values.length ? Math.min(...values) : 0;
  return {
    dailyMinutes,
    peakDailyFlexibleMinutes,
    dailyFlexibleLoadSpreadMinutes:
      peakDailyFlexibleMinutes - minimumDailyFlexibleMinutes,
    dailyFlexibleAverageMinutes: values.length
      ? Math.round(totalMinutes / values.length)
      : 0,
    activeFlexibleDays: values.filter((minutes) => minutes > 0).length,
  };
}

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function validateInput(input: SchedulingInput) {
  const horizonStart = toMs(input.settings.horizonStartAt);
  const horizonEnd = toMs(input.settings.horizonEndAt);
  if (horizonStart >= horizonEnd) throw new Error("Planning horizon is invalid");
  if (
    input.settings.capacityReservePercent < 0 ||
    input.settings.capacityReservePercent >= 100
  ) {
    throw new Error("Capacity reserve must be between 0 and 99 percent");
  }
  if (
    !["early-bird", "flexible", "night-owl"].includes(
      input.settings.workRhythm ?? "flexible",
    )
  ) {
    throw new Error("Work rhythm is invalid");
  }

  input.fixedEvents.forEach((event) => {
    if (toMs(event.startAt) >= toMs(event.endAt)) {
      throw new Error(`Fixed event ${event.id} has an invalid time range`);
    }
  });

  input.tasks.forEach((task) => {
    if (!task.estimateConfirmed) {
      throw new Error(`Task ${task.id} requires a confirmed estimate`);
    }
    if (task.estimatedMinutes <= 0 || task.estimatedMinutes % SLOT_MINUTES !== 0) {
      throw new Error(
        `Task ${task.id} duration must be a positive ${SLOT_MINUTES}-minute multiple`,
      );
    }
    if (toMs(task.earliestStartAt) >= toMs(task.deadlineAt)) {
      throw new Error(`Task ${task.id} has an invalid scheduling window`);
    }
    if (
      task.splitting.allowed &&
      (task.splitting.minimumBlockMinutes < SLOT_MINUTES ||
        task.splitting.minimumBlockMinutes % SLOT_MINUTES !== 0 ||
        task.splitting.minimumBlockMinutes > task.estimatedMinutes)
    ) {
      throw new Error(`Task ${task.id} has an invalid minimum block`);
    }
  });
}

function buildSlots(
  availability: AvailabilityWindow[],
  fixedEvents: FixedEvent[],
  input: SchedulingInput,
) {
  const horizonStart = toMs(input.settings.horizonStartAt);
  const horizonEnd = toMs(input.settings.horizonEndAt);
  const allowed = availability.filter((window) => window.preference === "allowed");
  const preferred = availability.filter(
    (window) => window.preference === "preferred",
  );
  const slotsByStart = new Map<number, WorkingSlot>();

  allowed.forEach((window) => {
    const start = roundUpToSlot(Math.max(horizonStart, toMs(window.startAt)));
    const end = Math.min(horizonEnd, toMs(window.endAt));
    for (let cursor = start; cursor + SLOT_MS <= end; cursor += SLOT_MS) {
      slotsByStart.set(cursor, {
        start: cursor,
        end: cursor + SLOT_MS,
        dayKey: dayKey(cursor, input.settings.timezone),
        preferred: false,
        occupied: false,
      });
    }
  });

  const slots = [...slotsByStart.values()].sort((a, b) => a.start - b.start);
  slots.forEach((slot) => {
    slot.preferred = preferred.some((window) =>
      overlaps(slot.start, slot.end, toMs(window.startAt), toMs(window.endAt)),
    );
    slot.occupied = fixedEvents.some((event) =>
      overlaps(slot.start, slot.end, toMs(event.startAt), toMs(event.endAt)),
    );
  });

  const days = new Map<string, DayCapacity>();
  slots.forEach((slot) => {
    if (slot.occupied) return;
    const current = days.get(slot.dayKey) ?? {
      freeSlots: 0,
      usableSlots: 0,
      scheduledSlots: 0,
    };
    current.freeSlots += 1;
    days.set(slot.dayKey, current);
  });
  days.forEach((capacity) => {
    const reserve = Math.ceil(
      capacity.freeSlots * (input.settings.capacityReservePercent / 100),
    );
    capacity.usableSlots = Math.max(0, capacity.freeSlots - reserve);
  });

  return { slots, days };
}

function detectFixedConflicts(events: FixedEvent[]) {
  const conflicts: [FixedEvent, FixedEvent][] = [];
  const sorted = [...events].sort(
    (a, b) => toMs(a.startAt) - toMs(b.startAt),
  );
  for (let left = 0; left < sorted.length; left += 1) {
    for (let right = left + 1; right < sorted.length; right += 1) {
      if (toMs(sorted[right].startAt) >= toMs(sorted[left].endAt)) break;
      if (
        overlaps(
          toMs(sorted[left].startAt),
          toMs(sorted[left].endAt),
          toMs(sorted[right].startAt),
          toMs(sorted[right].endAt),
        )
      ) {
        conflicts.push([sorted[left], sorted[right]]);
      }
    }
  }
  return conflicts;
}

function contiguousSegments(
  task: FlexibleTask,
  state: PlacementState,
  allowReserve: boolean,
) {
  const earliest = toMs(task.earliestStartAt);
  const deadline = toMs(task.deadlineAt);
  const eligible = state.slots.filter((slot) => {
    if (slot.occupied || slot.start < earliest || slot.end > deadline) return false;
    const capacity = state.days.get(slot.dayKey);
    if (!capacity) return false;
    return allowReserve || capacity.scheduledSlots < capacity.usableSlots;
  });

  const segments: WorkingSlot[][] = [];
  eligible.forEach((slot) => {
    const previous = segments.at(-1);
    const lastSlot = previous?.at(-1);
    if (
      previous &&
      lastSlot &&
      lastSlot.end === slot.start &&
      lastSlot.dayKey === slot.dayKey
    ) {
      previous.push(slot);
    } else {
      segments.push([slot]);
    }
  });

  return segments;
}

function candidateScore(
  segment: WorkingSlot[],
  blockSlots: number,
  state: PlacementState,
  horizonStart: number,
  input: SchedulingInput,
) {
  const capacity = state.days.get(segment[0].dayKey)!;
  const preferencePenalty = segment
    .slice(0, blockSlots)
    .some((slot) => !slot.preferred)
    ? 1
    : 0;
  const projectedDailyMinutes =
    (capacity.scheduledSlots + blockSlots) * SLOT_MINUTES;
  const durationMinutes = blockSlots * SLOT_MINUTES;
  const rhythmDistance = workRhythmDistanceMinutes(
    segment[0].start,
    durationMinutes,
    input.settings.timezone,
    input.settings.workRhythm ?? "flexible",
  );
  const timeOffset = (segment[0].start - horizonStart) / (24 * 60 * 60 * 1000);
  return projectedDailyMinutes * 100 +
    preferencePenalty * 6_000 +
    rhythmDistance * 25 +
    timeOffset;
}

function markBlock(
  task: FlexibleTask,
  segment: WorkingSlot[],
  blockSlots: number,
  state: PlacementState,
) {
  const selected = segment.slice(0, blockSlots);
  selected.forEach((slot) => {
    slot.occupied = true;
  });
  const capacity = state.days.get(selected[0].dayKey)!;
  capacity.scheduledSlots += blockSlots;
  state.blocks.push({
    id: `${task.id}-block-${state.blocks.filter((block) => block.taskId === task.id).length + 1}`,
    taskId: task.id,
    startAt: toIso(selected[0].start),
    endAt: toIso(selected.at(-1)!.end),
  });
}

function chooseBlockSize(
  remainingSlots: number,
  segmentSlots: number,
  minimumSlots: number,
) {
  const maximumBlockSlots = MAX_SPLIT_BLOCK_MINUTES / SLOT_MINUTES;
  const maximum = Math.min(
    remainingSlots,
    segmentSlots,
    maximumBlockSlots,
  );

  const canBeSplitIntoFutureBlocks = (slots: number) => {
    if (slots === 0) return true;
    const minimumBlockCount = Math.ceil(slots / maximumBlockSlots);
    const maximumBlockCount = Math.floor(slots / minimumSlots);
    return minimumBlockCount <= maximumBlockCount;
  };

  for (let size = maximum; size >= minimumSlots; size -= 1) {
    const after = remainingSlots - size;
    if (canBeSplitIntoFutureBlocks(after)) return size;
  }
  return 0;
}

function placeTask(
  task: FlexibleTask,
  state: PlacementState,
  requestedSlots: number,
  allowReserve: boolean,
  horizonStart: number,
  input: SchedulingInput,
) {
  let remaining = requestedSlots;
  const minimumSlots = task.splitting.allowed
    ? task.splitting.minimumBlockMinutes / SLOT_MINUTES
    : requestedSlots;

  while (remaining > 0) {
    const candidates = contiguousSegments(task, state, allowReserve)
      .flatMap((segment) => {
        const capacity = state.days.get(segment[0].dayKey)!;
        const remainingDayCapacity = allowReserve
          ? capacity.freeSlots - capacity.scheduledSlots
          : capacity.usableSlots - capacity.scheduledSlots;
        const available = Math.min(segment.length, remainingDayCapacity);
        const size = task.splitting.allowed
          ? chooseBlockSize(remaining, available, minimumSlots)
          : available >= remaining
            ? remaining
            : 0;
        if (size <= 0) return [];
        return Array.from(
          { length: segment.length - size + 1 },
          (_, offset) => {
            const placementSegment = segment.slice(offset, offset + size);
            return {
              segment: placementSegment,
              size,
              score: candidateScore(
                placementSegment,
                size,
                state,
                horizonStart,
                input,
              ),
            };
          },
        );
      })
      .filter((candidate) => candidate.size > 0)
      .sort(
        (a, b) =>
          a.score - b.score || a.segment[0].start - b.segment[0].start,
      );

    const candidate = candidates[0];
    if (!candidate) break;
    markBlock(task, candidate.segment, candidate.size, state);
    remaining -= candidate.size;
    if (!task.splitting.allowed) break;
  }

  return remaining;
}

function inferUnscheduledReason(
  task: FlexibleTask,
  remainingSlots: number,
  state: PlacementState,
  fixedConflict: boolean,
): UnscheduledReason {
  if (fixedConflict) return "hard-constraint-conflict";
  if (!task.splitting.allowed) {
    const longest = contiguousSegments(task, state, true).reduce(
      (maximum, segment) => Math.max(maximum, segment.length),
      0,
    );
    if (longest < remainingSlots) return "no-contiguous-block";
  }
  return "no-capacity-before-deadline";
}

let schedulerRuns = 0;

/** How many times `buildPlan` has run in this process. Tests read it to count runs. */
export function schedulerRunCount(): number {
  return schedulerRuns;
}

export function buildPlan(input: SchedulingInput): Plan {
  schedulerRuns += 1;
  validateInput(input);
  const fixedConflicts = detectFixedConflicts(input.fixedEvents);
  const { slots, days } = buildSlots(
    input.availability,
    input.fixedEvents,
    input,
  );
  const state: PlacementState = { slots, days, blocks: [] };
  const horizonStart = toMs(input.settings.horizonStartAt);
  const tasks = [...input.tasks].sort(
    (a, b) =>
      priorityRank[a.priority] - priorityRank[b.priority] ||
      toMs(a.deadlineAt) - toMs(b.deadlineAt) ||
      a.id.localeCompare(b.id),
  );
  const unscheduled: UnscheduledWork[] = [];

  tasks.forEach((task) => {
    const requestedSlots = task.estimatedMinutes / SLOT_MINUTES;
    let remaining = placeTask(
      task,
      state,
      requestedSlots,
      false,
      horizonStart,
      input,
    );
    if (remaining > 0 && task.priority === "must") {
      remaining = placeTask(
        task,
        state,
        remaining,
        true,
        horizonStart,
        input,
      );
    }
    if (remaining > 0) {
      unscheduled.push({
        taskId: task.id,
        remainingMinutes: remaining * SLOT_MINUTES,
        reason: inferUnscheduledReason(
          task,
          remaining,
          state,
          fixedConflicts.length > 0,
        ),
      });
    }
  });

  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const slotByStart = new Map(slots.map((slot) => [slot.start, slot]));
  const softPreferenceViolations = state.blocks.filter((block) => {
    for (
      let cursor = toMs(block.startAt);
      cursor < toMs(block.endAt);
      cursor += SLOT_MS
    ) {
      if (!slotByStart.get(cursor)?.preferred) return true;
    }
    return false;
  }).length;
  const reserveConsumedSlots = [...days.values()].reduce(
    (total, capacity) =>
      total + Math.max(0, capacity.scheduledSlots - capacity.usableSlots),
    0,
  );
  const unscheduledByPriority = (priority: Priority) =>
    unscheduled.reduce(
      (total, item) =>
        total +
        (taskById.get(item.taskId)?.priority === priority
          ? item.remainingMinutes
          : 0),
      0,
    );

  const eligibleDates = [...days.keys()];
  const loadBalance = calculateLoadBalance(
    state.blocks,
    input.settings.timezone,
    eligibleDates,
  );
  const workRhythmViolations = input.settings.workRhythm === "flexible"
    ? 0
    : state.blocks.filter((block) =>
        workRhythmDistanceMinutes(
          toMs(block.startAt),
          (toMs(block.endAt) - toMs(block.startAt)) / 60_000,
          input.settings.timezone,
          input.settings.workRhythm,
        ) > 0
      ).length;
  const metrics = {
    availableMinutes:
      [...days.values()].reduce((total, day) => total + day.freeSlots, 0) *
      SLOT_MINUTES,
    reservedMinutes:
      [...days.values()].reduce(
        (total, day) => total + (day.freeSlots - day.usableSlots),
        0,
      ) * SLOT_MINUTES,
    scheduledMinutes: state.blocks.reduce(
      (total, block) =>
        total + (toMs(block.endAt) - toMs(block.startAt)) / 60000,
      0,
    ),
    unscheduledMustMinutes: unscheduledByPriority("must"),
    unscheduledShouldMinutes: unscheduledByPriority("should"),
    unscheduledCouldMinutes: unscheduledByPriority("could"),
    softPreferenceViolations,
    peakDailyFlexibleMinutes: loadBalance.peakDailyFlexibleMinutes,
    dailyFlexibleLoadSpreadMinutes:
      loadBalance.dailyFlexibleLoadSpreadMinutes,
    dailyFlexibleAverageMinutes: loadBalance.dailyFlexibleAverageMinutes,
    activeFlexibleDays: loadBalance.activeFlexibleDays,
    workRhythmViolations,
  };

  const issues: PlanIssue[] = fixedConflicts.map(([left, right]) => ({
    code: "fixed-event-overlap",
    severity: "error",
    relatedIds: [left.id, right.id],
  }));
  if (metrics.unscheduledMustMinutes > 0) {
    issues.push({
      code: "must-work-unscheduled",
      severity: "error",
      relatedIds: unscheduled
        .filter((item) => taskById.get(item.taskId)?.priority === "must")
        .map((item) => item.taskId),
      minutes: metrics.unscheduledMustMinutes,
    });
  }
  if (metrics.unscheduledShouldMinutes > 0) {
    issues.push({
      code: "should-work-unscheduled",
      severity: "warning",
      relatedIds: unscheduled
        .filter((item) => taskById.get(item.taskId)?.priority === "should")
        .map((item) => item.taskId),
      minutes: metrics.unscheduledShouldMinutes,
    });
  }
  if (reserveConsumedSlots > 0) {
    issues.push({
      code: "capacity-reserve-consumed",
      severity: "warning",
      relatedIds: [],
      minutes: reserveConsumedSlots * SLOT_MINUTES,
    });
  }
  if (softPreferenceViolations > 0 || workRhythmViolations > 0) {
    const availabilityPreferenceBlockIds = state.blocks
      .filter((block) => {
        for (
          let cursor = toMs(block.startAt);
          cursor < toMs(block.endAt);
          cursor += SLOT_MS
        ) {
          if (!slotByStart.get(cursor)?.preferred) return true;
        }
        return false;
      })
      .map((block) => block.id);
    const workRhythmBlockIds = input.settings.workRhythm === "flexible"
      ? []
      : state.blocks
          .filter((block) =>
            workRhythmDistanceMinutes(
              toMs(block.startAt),
              (toMs(block.endAt) - toMs(block.startAt)) / 60_000,
              input.settings.timezone,
              input.settings.workRhythm,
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
  if (
    fixedConflicts.length > 0 ||
    metrics.unscheduledMustMinutes > 0
  ) {
    feasibility = "infeasible";
  } else if (
    metrics.unscheduledShouldMinutes > 0 ||
    reserveConsumedSlots > 0 ||
    softPreferenceViolations > 0 ||
    workRhythmViolations > 0
  ) {
    feasibility = "at-risk";
  }

  const fingerprintValue = JSON.stringify({
    fixedEvents: input.fixedEvents,
    tasks: input.tasks,
    availability: input.availability,
    settings: input.settings,
  });
  const inputFingerprint = stableHash(fingerprintValue);

  return {
    id: `proposal-${inputFingerprint}`,
    status: "proposed",
    generatedAt: input.settings.horizonStartAt,
    inputFingerprint,
    blocks: state.blocks.sort(
      (a, b) => toMs(a.startAt) - toMs(b.startAt),
    ),
    unscheduled,
    feasibility,
    metrics,
    issues,
  };
}
