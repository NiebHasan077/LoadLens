import { withEstimate, type RestOfWeek } from "./replan.ts";
import { buildPlan, buildSlots, type DividedWeek } from "./scheduler.ts";
import { minutesOf, SLOT_MINUTES, SLOT_MS } from "./scheduling-helpers.ts";
import type { FlexibleTask, ScheduledTaskBlock, SchedulingInput, Wish } from "./types.ts";
import { LIGHT_DAY_MINUTES, unwantedMinutes } from "./wishes.ts";
import { localMinuteOfDay } from "./zoned-time.ts";

// Whether another plan would come nearer to a student's wishes. LoadLens looks for
// one itself, so it can say that it found none, and not that there is none.

type Slot = DividedWeek["slots"][number];
type Work = Pick<ScheduledTaskBlock, "endAt" | "startAt" | "taskId">;

/** The week with each quarter hour closed to the tasks that a wish keeps out of it, and little room on a light day. */
function wantedWeek({ settings, tasks }: SchedulingInput, { days, slots }: DividedWeek, wishes: readonly Wish[]): DividedWeek {
  const isLight = (date: string) =>
    wishes.some((wish) => wish.kind === "light-day" && (wish.dates === null || wish.dates.includes(date)));
  const aboutHours = wishes.filter(({ kind }) => kind !== "light-day");
  const room = LIGHT_DAY_MINUTES / SLOT_MINUTES;
  return {
    slots: slots.map((slot) => {
      const from = localMinuteOfDay(slot.start, settings.timezone);
      const quarter = { date: slot.dayKey, from, to: from + SLOT_MINUTES };
      const isKeptOut = (taskId: string) => aboutHours.some((wish) => unwantedMinutes(wish, { ...quarter, taskId }) > 0);
      return { ...slot, closedTo: tasks.map(({ id }) => id).filter(isKeptOut) };
    }),
    days: new Map([...days].map(([date, day]) => [date, isLight(date)
      ? { ...day, freeSlots: Math.min(day.freeSlots, room), usableSlots: Math.min(day.usableSlots, room) }
      : day])),
  };
}

/** The week without the time that these quarter hours take. */
function without({ days, slots }: DividedWeek, taken: readonly Slot[]): DividedWeek {
  const starts = new Set(taken.map(({ start }) => start));
  return {
    slots: slots.map((slot) => starts.has(slot.start) ? { ...slot, occupied: true } : slot),
    days: new Map([...days].map(([date, day]) => {
      const count = taken.filter(({ dayKey }) => dayKey === date).length;
      return [date, {
        ...day,
        freeSlots: Math.max(0, day.freeSlots - count),
        usableSlots: Math.max(0, day.usableSlots - count),
      }];
    })),
  };
}

function isInWindow(task: FlexibleTask, start: number, end: number) {
  return start >= Date.parse(task.earliestStartAt) && end <= Date.parse(task.deadlineAt);
}

/** The starts of the quarter hours that a block takes. */
function startsOf({ endAt, startAt }: Work) {
  const starts: number[] = [];
  for (let start = Date.parse(startAt); start < Date.parse(endAt); start += SLOT_MS) starts.push(start);
  return starts;
}

/**
 * Whether these blocks go against a wish and LoadLens finds no plan that goes
 * less against them. It plans the same work again where the wishes want it, and
 * tries every other start for each block that is in the way.
 */
export function isNearestFound(
  { input, started }: RestOfWeek,
  blocks: readonly ScheduledTaskBlock[],
  wishes: readonly Wish[],
): boolean {
  const week = buildSlots(input);
  const wanted = wantedWeek(input, week, wishes);
  const slotAt = new Map(wanted.slots.map((slot) => [slot.start, slot]));
  const slotsOf = (block: Work) => startsOf(block).flatMap((start) => slotAt.get(start) ?? []);

  /** How many quarter hours of work go against the wishes, each once, and how many take from the reserve. */
  function measure(work: readonly Work[]) {
    const days = new Map<string, { all: number; wanted: number }>();
    for (const block of work) {
      for (const { closedTo, dayKey } of slotsOf(block)) {
        const day = days.get(dayKey) ?? { all: 0, wanted: 0 };
        day.all += 1;
        if (!closedTo?.includes(block.taskId)) day.wanted += 1;
        days.set(dayKey, day);
      }
    }
    let against = 0;
    let reserve = 0;
    for (const [date, day] of days) {
      against += day.all - Math.min(day.wanted, wanted.days.get(date)?.freeSlots ?? 0);
      reserve += Math.max(0, day.all - (week.days.get(date)?.usableSlots ?? 0));
    }
    return { against, reserve };
  }

  const now = measure(blocks);

  /** How many quarter hours of the same work have no place where the wishes want it. What has the least room goes first. */
  function withoutPlace() {
    const inOrder = input.tasks.flatMap((task) => {
      const minutes = minutesOf(blocks.filter(({ taskId }) => taskId === task.id));
      if (minutes === 0) return [];
      const open = wanted.slots.filter(({ closedTo, end, occupied, start }) =>
        !occupied && !closedTo?.includes(task.id) && isInWindow(task, start, end));
      return [{ room: open.length - minutes / SLOT_MINUTES, task: withEstimate(task, minutes) }];
    }).sort((one, other) => one.room - other.room);
    let left = wanted;
    let missing = 0;
    for (const { task } of inOrder) {
      const plan = buildPlan({ ...input, tasks: [task] }, started, left);
      left = without(left, plan.blocks.flatMap(slotsOf));
      missing += plan.unscheduled.reduce((total, { remainingMinutes }) => total + remainingMinutes, 0) / SLOT_MINUTES;
    }
    return missing;
  }

  /** Whether the plan comes nearer when this block alone starts at another time, and takes no more from the reserve. */
  function hasNearerStart(block: ScheduledTaskBlock) {
    const { taskId } = block;
    const task = input.tasks.find(({ id }) => id === taskId);
    const others = blocks.filter((other) => other !== block);
    if (!task || measure(others).against === now.against) return false;
    const free = new Set(without(wanted, others.flatMap(slotsOf)).slots.flatMap(({ occupied, start }) => occupied ? [] : [start]));
    const length = Date.parse(block.endAt) - Date.parse(block.startAt);
    return [...free].some((start) => {
      const end = start + length;
      const moved = { taskId, startAt: new Date(start).toISOString(), endAt: new Date(end).toISOString() };
      if (!isInWindow(task, start, end) || !startsOf(moved).every((slot) => free.has(slot))) return false;
      const then = measure([...others, moved]);
      return then.against < now.against && then.reserve <= now.reserve;
    });
  }

  return now.against > 0 && withoutPlace() >= now.against && !blocks.some(hasNearerStart);
}
