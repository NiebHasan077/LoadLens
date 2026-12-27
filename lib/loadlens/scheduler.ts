import { workThatCanWait } from "./later-work.ts";
import type {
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
import {
  MAX_SPLIT_BLOCK_MINUTES,
  overlaps,
  PRIORITY_RANK,
  SLOT_MINUTES,
  SLOT_MS,
  slotStarts,
  stableHash,
} from "./scheduling-helpers.ts";
import { localDate, localMinuteOfDay, toZonedIso } from "./zoned-time.ts";

/** A quarter hour in which the student may work, taken or not. */
type WorkingSlot = {
  start: number;
  end: number;
  /** The start as the student's clocks show it, and its date. */
  startAt: string;
  dayKey: string;
  preferred: boolean;
  occupied: boolean;
  /** The tasks that a caller keeps out of it. */
  closedTo?: readonly string[];
};

type DayCapacity = {
  freeSlots: number;
  usableSlots: number;
  scheduledSlots: number;
  startedMinutes: number;
};

type PlacementState = {
  slots: WorkingSlot[];
  days: Map<string, DayCapacity>;
  blocks: ScheduledTaskBlock[];
};

/** What a plan follows of when the student likes to work. */
type Preferences = {
  preferredHours: boolean;
  workRhythm: WorkRhythm;
};

function toMs(value: string) {
  const result = Date.parse(value);
  if (!Number.isFinite(result)) throw new Error(`Invalid timestamp: ${value}`);
  return result;
}

function toIso(value: number) {
  return new Date(value).toISOString();
}

function blockMinutes(block: { startAt: string; endAt: string }) {
  return (toMs(block.endAt) - toMs(block.startAt)) / 60_000;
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

/** How the work of these blocks is spread over the eligible dates. Work on any other date does not count. */
export function calculateLoadBalance(
  blocks: ReadonlyArray<{ startAt: string; endAt: string }>,
  timezone: string,
  eligibleDates: string[],
) {
  const dailyMinutes = new Map(eligibleDates.map((date) => [date, 0]));
  blocks.forEach((block) => {
    const date = localDate(block.startAt, timezone);
    const minutes = dailyMinutes.get(date);
    if (minutes !== undefined) dailyMinutes.set(date, minutes + blockMinutes(block));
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

/** Throws when a week holds something that the scheduler cannot plan with. */
export function assertPlannable(input: SchedulingInput) {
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

/** The hours of a week in which the student works, and all that takes some of them up. */
type TakenHours = Pick<SchedulingInput, "availability" | "settings"> & {
  fixedEvents: ReadonlyArray<Pick<FixedEvent, "startAt" | "endAt">>;
};

/**
 * The input's week as quarter hours, and what each of its days holds. This is
 * the one rule for which of them are free and which are preferred.
 */
export function buildSlots({ availability, fixedEvents, settings }: TakenHours) {
  const horizonStart = toMs(settings.horizonStartAt);
  const horizonEnd = toMs(settings.horizonEndAt);
  // Every quarter hour is held against all of these, so their times are read once, before.
  const [allowed, preferred, events] = [
    availability.filter(({ preference }) => preference === "allowed"),
    availability.filter(({ preference }) => preference === "preferred"),
    fixedEvents,
  ].map((items) => items.map(({ endAt, startAt }) => ({ start: toMs(startAt), end: toMs(endAt) })));
  const starts = slotStarts(allowed.map(({ end, start }) => ({
    start: Math.max(horizonStart, start),
    end: Math.min(horizonEnd, end),
  })));
  const slots = starts.map((start): WorkingSlot => {
    const end = start + SLOT_MS;
    const isIn = (span: { start: number; end: number }) => overlaps(start, end, span.start, span.end);
    const startAt = toZonedIso(start, settings.timezone);
    return {
      start,
      end,
      startAt,
      dayKey: startAt.slice(0, 10),
      preferred: preferred.some(isIn),
      occupied: events.some(isIn),
    };
  });

  const days = new Map<string, DayCapacity>();
  slots.forEach((slot) => {
    if (slot.occupied) return;
    const current = days.get(slot.dayKey) ?? {
      freeSlots: 0,
      usableSlots: 0,
      scheduledSlots: 0,
      startedMinutes: 0,
    };
    current.freeSlots += 1;
    days.set(slot.dayKey, current);
  });
  days.forEach((capacity) => {
    const reserve = Math.ceil(
      capacity.freeSlots * (settings.capacityReservePercent / 100),
    );
    capacity.usableSlots = Math.max(0, capacity.freeSlots - reserve);
  });

  return { slots, days };
}

/** The input's week in quarter hours and days, which one request needs more than once. */
export type DividedWeek = ReturnType<typeof buildSlots>;

/** The local dates on which the input leaves time for flexible work. */
export function datesWithFreeTime(input: SchedulingInput) {
  return [...buildSlots(input).days.keys()];
}

/**
 * A plan names no more overlaps than this. A hundred events at the same time make
 * 4,950 of them, which is more than a page can show or a save can hold.
 */
const MOST_CONFLICTS = 100;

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
        if (conflicts.length === MOST_CONFLICTS) return conflicts;
      }
    }
  }
  return conflicts;
}

/** Quarter hours as the stretches that they make. One goes on, within its day, until a quarter hour is missing. */
export function stretchesOf(slots: readonly WorkingSlot[]) {
  const stretches: WorkingSlot[][] = [];
  slots.forEach((slot) => {
    const previous = stretches.at(-1);
    const lastSlot = previous?.at(-1);
    if (
      previous &&
      lastSlot &&
      lastSlot.end === slot.start &&
      lastSlot.dayKey === slot.dayKey
    ) {
      previous.push(slot);
    } else {
      stretches.push([slot]);
    }
  });
  return stretches;
}

function contiguousSegments(
  task: FlexibleTask,
  state: PlacementState,
  allowReserve: boolean,
) {
  const earliest = toMs(task.earliestStartAt);
  const deadline = toMs(task.deadlineAt);
  const eligible = state.slots.filter((slot) => {
    if (slot.occupied || slot.closedTo?.includes(task.id) || slot.start < earliest || slot.end > deadline) return false;
    const capacity = state.days.get(slot.dayKey);
    if (!capacity) return false;
    return allowReserve || capacity.scheduledSlots < capacity.usableSlots;
  });
  return stretchesOf(eligible);
}

function candidateScore(
  segment: WorkingSlot[],
  blockSlots: number,
  state: PlacementState,
  horizonStart: number,
  timezone: string,
  workRhythm: WorkRhythm,
) {
  const capacity = state.days.get(segment[0].dayKey)!;
  const projectedDailyMinutes =
    capacity.startedMinutes + (capacity.scheduledSlots + blockSlots) * SLOT_MINUTES;
  const durationMinutes = blockSlots * SLOT_MINUTES;
  const rhythmDistance = workRhythmDistanceMinutes(
    segment[0].start,
    durationMinutes,
    timezone,
    workRhythm,
  );
  const timeOffset = (segment[0].start - horizonStart) / (24 * 60 * 60 * 1000);
  return projectedDailyMinutes * 100 +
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
  { settings }: SchedulingInput,
  { preferredHours, workRhythm }: Preferences,
) {
  const horizonStart = toMs(settings.horizonStartAt);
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
              isLessLiked: preferredHours && placementSegment.some(({ preferred }) => !preferred),
              score: candidateScore(
                placementSegment,
                size,
                state,
                horizonStart,
                settings.timezone,
                workRhythm,
              ),
            };
          },
        );
      })
      .filter((candidate) => candidate.size > 0)
      .sort(
        (a, b) =>
          Number(a.isLessLiked) - Number(b.isLessLiked) ||
          a.score - b.score ||
          a.segment[0].start - b.segment[0].start,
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

/** The blocks that lie outside the preferred hours, and those that do not fit the work rhythm. */
export function blocksOutsidePreferences(
  input: SchedulingInput,
  blocks: ScheduledTaskBlock[],
  { slots }: Pick<DividedWeek, "slots"> = buildSlots(input),
) {
  const { timezone, workRhythm } = input.settings;
  const slotByStart = new Map(slots.map((slot) => [slot.start, slot]));
  return {
    outsidePreferredHours: blocks.filter((block) => {
      for (let cursor = toMs(block.startAt); cursor < toMs(block.endAt); cursor += SLOT_MS) {
        if (!slotByStart.get(cursor)?.preferred) return true;
      }
      return false;
    }),
    outsideWorkRhythm: blocks.filter((block) =>
      workRhythmDistanceMinutes(toMs(block.startAt), blockMinutes(block), timezone, workRhythm) > 0
    ),
  };
}

/** What puts a week at risk, or keeps it from fitting. A plan's other issues are notes. */
export function problemsOf({ issues }: Pick<Plan, "issues">) {
  return issues.filter(({ severity }) => severity !== "info");
}

/** The minutes of the protected reserve that a plan uses. */
export function reserveConsumedMinutes({ issues }: Pick<Plan, "issues">) {
  return issues.find(({ code }) => code === "capacity-reserve-consumed")?.minutes ?? 0;
}

/**
 * What blocks placed in the input's week mean for it: the numbers of the plan,
 * what needs attention, and whether everything fits. A caller that has already
 * divided the week into slots and days can pass them.
 */
export function measurePlan(
  input: SchedulingInput,
  { blocks, unscheduled }: Pick<Plan, "blocks" | "unscheduled">,
  { slots, days } = buildSlots(input),
): Pick<Plan, "feasibility" | "metrics" | "issues"> {
  const { timezone } = input.settings;
  const { outsidePreferredHours, outsideWorkRhythm } = blocksOutsidePreferences(input, blocks, { slots });
  const priorityOf = new Map(input.tasks.map((task) => [task.id, task.priority]));
  const canWait = workThatCanWait(input, unscheduled);
  const unscheduledWork = (priority: Priority) =>
    unscheduled.filter(({ taskId }) => priorityOf.get(taskId) === priority && !canWait.has(taskId));
  const unscheduledMinutes = (priority: Priority) =>
    unscheduledWork(priority).reduce((total, item) => total + item.remainingMinutes, 0);
  const { dailyMinutes, ...loadBalance } = calculateLoadBalance(blocks, timezone, [...days.keys()]);
  const total = (countSlots: (day: DayCapacity, date: string) => number) =>
    [...days].reduce((slotCount, [date, day]) => slotCount + countSlots(day, date), 0) * SLOT_MINUTES;
  const reserveMinutes = total((day, date) =>
    Math.max(0, (dailyMinutes.get(date) ?? 0) / SLOT_MINUTES - day.usableSlots));

  const metrics = {
    availableMinutes: total((day) => day.freeSlots),
    reservedMinutes: total((day) => day.freeSlots - day.usableSlots),
    scheduledMinutes: blocks.reduce((sum, block) => sum + blockMinutes(block), 0),
    unscheduledMustMinutes: unscheduledMinutes("must"),
    unscheduledShouldMinutes: unscheduledMinutes("should"),
    unscheduledCouldMinutes: unscheduledMinutes("could"),
    softPreferenceViolations: outsidePreferredHours.length,
    peakDailyFlexibleMinutes: loadBalance.peakDailyFlexibleMinutes,
    dailyFlexibleLoadSpreadMinutes: loadBalance.dailyFlexibleLoadSpreadMinutes,
    dailyFlexibleAverageMinutes: loadBalance.dailyFlexibleAverageMinutes,
    activeFlexibleDays: loadBalance.activeFlexibleDays,
    workRhythmViolations: outsideWorkRhythm.length,
  };

  const issues: PlanIssue[] = detectFixedConflicts(input.fixedEvents).map(([left, right]) => ({
    code: "fixed-event-overlap",
    severity: "error",
    relatedIds: [left.id, right.id],
  }));
  if (metrics.unscheduledMustMinutes > 0) {
    issues.push({
      code: "must-work-unscheduled",
      severity: "error",
      relatedIds: unscheduledWork("must").map((item) => item.taskId),
      minutes: metrics.unscheduledMustMinutes,
    });
  }
  if (metrics.unscheduledShouldMinutes > 0) {
    issues.push({
      code: "should-work-unscheduled",
      severity: "warning",
      relatedIds: unscheduledWork("should").map((item) => item.taskId),
      minutes: metrics.unscheduledShouldMinutes,
    });
  }
  if (reserveMinutes > 0) {
    issues.push({
      code: "capacity-reserve-consumed",
      severity: "warning",
      relatedIds: [],
      minutes: reserveMinutes,
    });
  }
  if (outsidePreferredHours.length > 0 || outsideWorkRhythm.length > 0) {
    issues.push({
      code: "soft-preference-violated",
      severity: "info",
      relatedIds: [...new Set(
        [...outsidePreferredHours, ...outsideWorkRhythm].map((block) => block.id),
      )],
    });
  }

  const feasibility: FeasibilityState = issues.some((issue) => issue.severity === "error")
    ? "infeasible"
    : problemsOf({ issues }).length > 0 ? "at-risk" : "feasible";
  return { feasibility, metrics, issues };
}

/** The plan that puts the input's work into these blocks and leaves the rest of it out. */
export function planWith(
  input: SchedulingInput,
  { blocks, unscheduled }: Pick<Plan, "blocks" | "unscheduled">,
  week: DividedWeek = buildSlots(input),
): Plan {
  const { availability, fixedEvents, settings, tasks } = input;
  const inputFingerprint = stableHash(JSON.stringify({ fixedEvents, tasks, availability, settings }));
  return {
    id: `proposal-${inputFingerprint}`,
    status: "proposed",
    generatedAt: settings.horizonStartAt,
    inputFingerprint,
    blocks,
    unscheduled,
    ...measurePlan(input, { blocks, unscheduled }, week),
  };
}

/** Whether the week has room for more of its work in `plan` than in `other`, or needs less of the reserve for it. */
function fitsMore(plan: Plan, other: Plan) {
  const [mine, theirs] = [plan, other].map(({ issues, metrics }) =>
    [metrics.unscheduledMustMinutes, metrics.unscheduledShouldMinutes, reserveConsumedMinutes({ issues })]);
  const first = mine.findIndex((minutes, index) => minutes !== theirs[index]);
  return first >= 0 && mine[first] < theirs[first];
}

/** Puts one task after the other where it suits the week and the student best. */
function placeWork(
  input: SchedulingInput,
  week: DividedWeek,
  started: ScheduledTaskBlock[],
  preferences: Preferences,
) {
  const fixedConflicts = detectFixedConflicts(input.fixedEvents);
  // A copy, since the week can be planned more than once.
  const days = new Map([...week.days].map(([date, day]) => [date, { ...day }]));
  started.forEach((block) => {
    const day = days.get(localDate(block.startAt, input.settings.timezone));
    if (day) day.startedMinutes += blockMinutes(block);
  });
  const state: PlacementState = { slots: week.slots.map((slot) => ({ ...slot })), days, blocks: [] };
  const tasks = [...input.tasks].sort(
    (a, b) =>
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      toMs(a.deadlineAt) - toMs(b.deadlineAt) ||
      a.id.localeCompare(b.id),
  );
  const unscheduled: UnscheduledWork[] = [];

  /** Whether this much of a task can be left for the weeks after, with all that is left already. */
  const canWait = ({ id }: FlexibleTask, slots: number) =>
    workThatCanWait(input, [...unscheduled, { taskId: id, remainingMinutes: slots * SLOT_MINUTES }]).has(id);

  tasks.forEach((task) => {
    const requestedSlots = task.estimatedMinutes / SLOT_MINUTES;
    let remaining = placeTask(task, state, requestedSlots, false, input, preferences);
    if (remaining > 0 && task.priority === "must" && !canWait(task, remaining)) {
      remaining = placeTask(task, state, remaining, true, input, preferences);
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

  return { blocks: state.blocks.sort((a, b) => toMs(a.startAt) - toMs(b.startAt)), unscheduled };
}

/**
 * Plans the input's tasks. `started` holds blocks from before the input's
 * horizon, which are not planned again: they only count in the load of their
 * day, so a day that already holds work gets less of what is left.
 *
 * What the student likes may not cost them work that fits. So a week that does not
 * fit in the preferred hours and the work rhythm is planned without the one, without
 * the other and without both, until it fits. The plan with the most room counts, and
 * of equal ones the first. A caller that has divided the week already can pass that.
 */
export function buildPlan(
  input: SchedulingInput,
  started: ScheduledTaskBlock[] = [],
  divided?: DividedWeek,
): Plan {
  assertPlannable(input);
  const week = divided ?? buildSlots(input);
  const planFor = (preferences: Preferences) =>
    planWith(input, placeWork(input, week, started, preferences), week);
  const { workRhythm = "flexible" } = input.settings;
  const rhythms = [...new Set<WorkRhythm>([workRhythm, "flexible"])];
  const [likedMost, ...others] = rhythms.flatMap((rhythm) =>
    [true, false].map((preferredHours): Preferences => ({ preferredHours, workRhythm: rhythm })));
  let best = planFor(likedMost);
  for (const preferences of others) {
    if (best.feasibility === "feasible") break;
    const plan = planFor(preferences);
    if (fitsMore(plan, best)) best = plan;
  }
  return best;
}
