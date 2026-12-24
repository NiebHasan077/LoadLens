import { planRest, restOfWeek } from "./replan.ts";
import { blocksOutsidePreferences, calculateLoadBalance, datesWithFreeTime } from "./scheduler.ts";
import { minutesOf } from "./scheduling-helpers.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { localDate } from "./zoned-time.ts";

// An AI plan beside the local plan. Both have passed the same checks, so all
// that is said about them here comes from facts and nothing from the model.

/** What a block gains or loses by its other time. */
export type MoveEffect =
  | "off-busiest-day"
  | "into-preferred-hours"
  | "out-of-preferred-hours"
  | "into-work-rhythm"
  | "out-of-work-rhythm"
  | "sooner"
  | "later";

export type BlockMove = {
  /** The block as the AI plan has it. */
  block: ScheduledTaskBlock;
  title: string;
  minutes: number;
  /** When it starts in the local plan. Null when that plan divides the task's work differently. */
  from: string | null;
  effects: MoveEffect[];
};

export type PlanComparison = {
  localPlan: Plan;
  /** The local dates with the most work in the local plan, of those that could still change. */
  busiestDays: string[];
  /** The blocks that start at another time, in the order of the AI plan. */
  moves: BlockMove[];
};

function times({ endAt, startAt }: ScheduledTaskBlock) {
  return `${Date.parse(startAt)} ${Date.parse(endAt)}`;
}

/**
 * One task's blocks that only the AI plan has, each with the block of the same
 * length that only the local plan has: the first with the first, and so on.
 */
function movedBlocks(planned: ScheduledTaskBlock[], local: ScheduledTaskBlock[]) {
  const without = (blocks: ScheduledTaskBlock[], others: ScheduledTaskBlock[]) => {
    const kept = new Set(others.map(times));
    return blocks.filter((block) => !kept.has(times(block)));
  };
  const left = without(local, planned);
  return without(planned, local).map((block) => {
    const index = left.findIndex((other) => minutesOf([other]) === minutesOf([block]));
    return { block, before: index === -1 ? null : left.splice(index, 1)[0] };
  });
}

/**
 * What the AI plan of a week changes against the local plan. The local
 * scheduler makes that one again, as of the moment the AI plan was made for, so
 * it is not saved: work that had started by then is in both.
 */
export function comparePlans(input: SchedulingInput, plan: Plan): PlanComparison {
  const { timezone } = input.settings;
  const rest = restOfWeek(input, plan, Date.parse(plan.generatedAt));
  const localPlan = planRest(rest);

  const openDates = datesWithFreeTime(rest.input);
  const minutesByDay = ({ blocks }: Plan) => calculateLoadBalance(blocks, timezone, openDates).dailyMinutes;
  const [plannedMinutes, localMinutes] = [plan, localPlan].map(minutesByDay);
  const most = Math.max(...openDates.map((date) => localMinutes.get(date) ?? 0));
  const busiestDays = openDates.filter((date) => localMinutes.get(date) === most);
  const isLighter = (date: string) => (plannedMinutes.get(date) ?? 0) < (localMinutes.get(date) ?? 0);

  const { outsidePreferredHours, outsideWorkRhythm } =
    blocksOutsidePreferences(input, [...plan.blocks, ...localPlan.blocks]);

  function effectsOf(block: ScheduledTaskBlock, before: ScheduledTaskBlock): MoveEffect[] {
    const effects: MoveEffect[] = [];
    const day = localDate(before.startAt, timezone);
    if (busiestDays.includes(day) && isLighter(day)) effects.push("off-busiest-day");
    const was = (outside: ScheduledTaskBlock[]) => outside.includes(before);
    const is = (outside: ScheduledTaskBlock[]) => outside.includes(block);
    if (was(outsidePreferredHours) && !is(outsidePreferredHours)) effects.push("into-preferred-hours");
    if (!was(outsidePreferredHours) && is(outsidePreferredHours)) effects.push("out-of-preferred-hours");
    if (was(outsideWorkRhythm) && !is(outsideWorkRhythm)) effects.push("into-work-rhythm");
    if (!was(outsideWorkRhythm) && is(outsideWorkRhythm)) effects.push("out-of-work-rhythm");
    if (effects.length > 0) return effects;
    return [Date.parse(block.startAt) < Date.parse(before.startAt) ? "sooner" : "later"];
  }

  const moves = input.tasks.flatMap(({ id, title }) => {
    const ofTask = ({ blocks }: Plan) => blocks.filter(({ taskId }) => taskId === id);
    return movedBlocks(ofTask(plan), ofTask(localPlan)).map(({ before, block }): BlockMove => ({
      block,
      title,
      minutes: minutesOf([block]),
      from: before && before.startAt,
      effects: before ? effectsOf(block, before) : [],
    }));
  });
  return {
    localPlan,
    busiestDays,
    moves: moves.sort((left, right) => Date.parse(left.block.startAt) - Date.parse(right.block.startAt)),
  };
}
