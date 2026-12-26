import { isNearestFound } from "./nearest-plan.ts";
import { blocksAhead, planAsOf, planRest, restOfWeek } from "./replan.ts";
import { blocksOutsidePreferences, calculateLoadBalance, datesWithFreeTime } from "./scheduler.ts";
import { blockKey, minutesOf } from "./scheduling-helpers.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { onLocalClock, unwantedMinutes, weighWishes, wishReading } from "./wishes.ts";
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
  /** The student's wishes that its other time helps or goes against, by their words. */
  wishes: Array<{ words: string; isHelped: boolean }>;
};

export type PlanComparison = {
  /** With its numbers as of the moment that the AI plan was made for. */
  localPlan: Plan;
  /** The local dates with the most work in the local plan, of those that could still change. */
  busiestDays: string[];
  /** The blocks that start at another time, in the order of the AI plan. */
  moves: BlockMove[];
  /**
   * The wishes that LoadLens can plan for, in the student's words and as it
   * reads them, with the minutes of either plan that go against each.
   */
  wishes: Array<{ words: string; reading: string; minutes: number; localMinutes: number }>;
  /** Whether the AI plan misses one of them and LoadLens finds no plan that comes nearer. */
  isNearest: boolean;
};

/**
 * One task's blocks that only the AI plan has, each with the block of the same
 * length that only the local plan has: the first with the first, and so on.
 */
function movedBlocks(planned: ScheduledTaskBlock[], local: ScheduledTaskBlock[]) {
  const without = (blocks: ScheduledTaskBlock[], others: ScheduledTaskBlock[]) => {
    const kept = new Set(others.map(blockKey));
    return blocks.filter((block) => !kept.has(blockKey(block)));
  };
  const left = without(local, planned);
  return without(planned, local).map((block) => {
    const index = left.findIndex((other) => minutesOf([other]) === minutesOf([block]));
    return { block, before: index === -1 ? null : left.splice(index, 1)[0] };
  });
}

/**
 * What the AI plan of a week changes against the local plan that it took the
 * place of, `had`. Work that had started by then is in both. For an AI plan that
 * was saved without that one, the scheduler plans the week again as of the
 * moment the AI plan was made for.
 */
export function comparePlans(input: SchedulingInput, plan: Plan, had?: Plan): PlanComparison {
  const { timezone } = input.settings;
  const madeFor = Date.parse(plan.generatedAt);
  const rest = restOfWeek(input, plan, madeFor);
  const localPlan = had ? planAsOf(input, had, madeFor) : planRest(rest);

  const openDates = datesWithFreeTime(rest.input);
  const minutesByDay = ({ blocks }: Plan) => calculateLoadBalance(blocks, timezone, openDates).dailyMinutes;
  const [plannedMinutes, localMinutes] = [plan, localPlan].map(minutesByDay);
  const most = Math.max(...openDates.map((date) => localMinutes.get(date) ?? 0));
  const busiestDays = openDates.filter((date) => localMinutes.get(date) === most);
  const isLighter = (date: string) => (plannedMinutes.get(date) ?? 0) < (localMinutes.get(date) ?? 0);

  const { outsidePreferredHours, outsideWorkRhythm } =
    blocksOutsidePreferences(input, [...plan.blocks, ...localPlan.blocks]);

  // Work that had started by then was no longer the AI's to plan.
  const plannable = (plan.wishes?.read ?? []).filter((wish) => wish.kind !== "other");
  const ahead = blocksAhead(rest, plan);
  const weighed = weighWishes(plannable, ahead, blocksAhead(rest, localPlan), timezone);

  function wishesOf(block: ScheduledTaskBlock, before: ScheduledTaskBlock): BlockMove["wishes"] {
    if (weighed.length === 0) return [];
    const [now, then] = onLocalClock([block, before], timezone);
    return weighed.flatMap(({ localMinutes, minutes, wish }): BlockMove["wishes"] => {
      const more = unwantedMinutes(wish, now) - unwantedMinutes(wish, then);
      if (more < 0 && minutes < localMinutes) return [{ words: wish.words, isHelped: true }];
      if (more > 0 && minutes > 0) return [{ words: wish.words, isHelped: false }];
      return [];
    });
  }

  function effectsOf(block: ScheduledTaskBlock, before: ScheduledTaskBlock): MoveEffect[] {
    const effects: MoveEffect[] = [];
    const [day, wasOn] = [block, before].map(({ startAt }) => localDate(startAt, timezone));
    if (day !== wasOn && busiestDays.includes(wasOn) && isLighter(wasOn)) effects.push("off-busiest-day");
    const was = (outside: ScheduledTaskBlock[]) => outside.includes(before);
    const is = (outside: ScheduledTaskBlock[]) => outside.includes(block);
    if (was(outsidePreferredHours) && !is(outsidePreferredHours)) effects.push("into-preferred-hours");
    if (!was(outsidePreferredHours) && is(outsidePreferredHours)) effects.push("out-of-preferred-hours");
    if (was(outsideWorkRhythm) && !is(outsideWorkRhythm)) effects.push("into-work-rhythm");
    if (!was(outsideWorkRhythm) && is(outsideWorkRhythm)) effects.push("out-of-work-rhythm");
    return effects;
  }

  /** What a block's other time is good or bad for or, when it is neither, which way it moved. */
  function changesOf(block: ScheduledTaskBlock, before: ScheduledTaskBlock): Pick<BlockMove, "effects" | "wishes"> {
    const changes = { effects: effectsOf(block, before), wishes: wishesOf(block, before) };
    if (changes.effects.length > 0 || changes.wishes.length > 0) return changes;
    return { ...changes, effects: [Date.parse(block.startAt) < Date.parse(before.startAt) ? "sooner" : "later"] };
  }

  const moves = input.tasks.flatMap(({ id, title }) => {
    const ofTask = ({ blocks }: Plan) => blocks.filter(({ taskId }) => taskId === id);
    return movedBlocks(ofTask(plan), ofTask(localPlan)).map(({ before, block }): BlockMove => ({
      block,
      title,
      minutes: minutesOf([block]),
      from: before && before.startAt,
      ...(before ? changesOf(block, before) : { effects: [], wishes: [] }),
    }));
  });
  return {
    localPlan,
    busiestDays,
    moves: moves.sort((left, right) => Date.parse(left.block.startAt) - Date.parse(right.block.startAt)),
    wishes: weighed.map(({ wish, ...minutes }) =>
      ({ words: wish.words, reading: wishReading(wish, input.tasks), ...minutes })),
    isNearest: isNearestFound(rest, ahead, plannable),
  };
}
