import { arrayOf, ContractError, object, string } from "./contract.ts";
import { firstMisplaced, isPlanOf } from "./plan-rules.ts";
import {
  planningContextFromBaseline,
  type ClaudePlanningContext,
  type PlanningContextOptions,
} from "./planning-context.ts";
import {
  assertPlannable,
  buildPlan,
  buildSlots,
  calculateLoadBalance,
  measurePlan,
  planWith,
  reserveConsumedMinutes,
  type DividedWeek,
} from "./scheduler.ts";
import type { Plan, ScheduledTaskBlock, SchedulingInput } from "./types.ts";
import { blockKey, stableHash } from "./scheduling-helpers.ts";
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

function haveSameBlocks(...plans: Array<Array<Parameters<typeof blockKey>[0]>>) {
  const [one, other] = plans.map((blocks) => blocks.map(blockKey).sort().join());
  return one === other;
}

/** What a request says beside the week that is left to plan. */
export type ScheduleRequest = PlanningContextOptions & {
  /** The local plan that the student has for this week, which the AI plan is held against. */
  localPlan?: Pick<Plan, "blocks" | "unscheduled">;
};

export type PreparedClaudeSchedule =
  | { feasible: false; baseline: Plan }
  | {
      feasible: true;
      baseline: Plan;
      context: ClaudePlanningContext;
      /** The plan in the model's answer. Throws a PlanRejection when it breaks a rule. */
      validate: (value: unknown) => Plan;
    };

/** What a candidate is held against: the local plan of what is left, and the blocks that have started. */
type LocalSide = { baseline: Plan; started: ScheduledTaskBlock[] };

function mustWorkFits(baseline: Plan) {
  return (
    baseline.feasibility !== "infeasible" &&
    baseline.metrics.unscheduledMustMinutes === 0
  );
}

/**
 * Takes the student's local plan as the baseline of a schedule request or, when
 * there is none that fits the week, runs the scheduler once for it. The baseline
 * feeds the planning context and every validation of a model candidate, so a
 * request with several attempts does not run the scheduler again.
 */
export function prepareClaudeSchedule(
  input: SchedulingInput,
  { localPlan, ...options }: ScheduleRequest = {},
): PreparedClaudeSchedule {
  assertPlannable(input);
  const { started = [] } = options;
  const week = buildSlots(input);
  const baseline = localPlan && isPlanOf(input, localPlan, week)
    ? planWith(input, localPlan, week)
    : buildPlan(input, started, week);
  if (!mustWorkFits(baseline)) return { feasible: false, baseline };
  const context = planningContextFromBaseline(input, baseline, options, week);
  return {
    feasible: true,
    baseline,
    context,
    validate: (value) => validateAgainstBaseline(input, value, context, { baseline, started, week }),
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
    { baseline, started: [], week },
  );
}

/**
 * Holds blocks, in order of time, against the week itself and one another. A
 * start from the context already promises that a block fits the week, and is not
 * taken at its word.
 */
function assertBlocksFit(
  input: SchedulingInput,
  blocks: ReturnType<typeof placedBlocks>,
  week: DividedWeek,
) {
  const misplaced = firstMisplaced(input, blocks, week);
  if (!misplaced) return;
  const { block, previous, rule } = misplaced;
  if (!previous || rule !== "no-overlap") {
    throw new PlanRejection("start", `Claude placed ${block.blockId} against the rule ${rule}`);
  }
  const placement = ({ blockId, endAt, startAt }: typeof block) => {
    const [from, to] = [startAt, endAt].map((time) => toZonedIso(time, input.settings.timezone));
    return `${blockId} (${from}–${to})`;
  };
  throw new PlanRejection(
    "overlap",
    `Overlapping placements: ${placement(previous)} and ${placement(block)}. Choose a different supplied candidateStartAt for at least one of these block IDs.`,
  );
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
 * the plan nearer to the wishes. A wish is about the work that is left to plan,
 * and a day also holds what has started on it.
 */
function assertWorthwhile(
  plan: Plan,
  { baseline, started }: LocalSide,
  { loadBalance, timezone, wishes }: ClaudePlanningContext,
) {
  const weighed = weighWishes(plan.wishes?.read ?? [], plan.blocks, baseline.blocks, timezone);
  const against = weighed.reduce((total, { minutes }) => total + minutes, 0);
  const localAgainst = weighed.reduce((total, { localMinutes }) => total + localMinutes, 0);
  if (against > localAgainst) {
    const each = weighed.map(({ localMinutes, minutes, wish }) =>
      `${wish.kind}: ${minutes}, and ${localMinutes} in LoadLens's own plan`);
    throw new PlanRejection(
      "wishes",
      `Claude's schedule has ${against} minutes of work that go against the wishes, and LoadLens's own plan has ` +
        `${localAgainst} minutes. By wish, in your order and each once: ${each.join("; ")}. Move the blocks that go against them.`,
    );
  }

  const isNearer = wishes !== null && against < localAgainst;
  const maximumPeak = isNearer ? wishes.maximumPeakMinutes : loadBalance.maximumPeakMinutes;
  const maximumSpread = isNearer ? Infinity : loadBalance.maximumSpreadMinutes;
  const {
    dailyFlexibleLoadSpreadMinutes: spread,
    dailyMinutes,
    peakDailyFlexibleMinutes: peak,
  } = calculateLoadBalance([...started, ...plan.blocks], timezone, loadBalance.eligibleDates);
  if (peak <= maximumPeak && spread <= maximumSpread) return;
  const dailySummary = [...dailyMinutes].map(([date, minutes]) => `${date}=${minutes}`).join(", ");
  throw new PlanRejection(
    "balance",
    `Claude returned a skewed load distribution. Daily minutes with loadBalance.startedMinutes: ${dailySummary}. ` +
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
  local: LocalSide & { week: DividedWeek },
): Plan {
  const { baseline, week } = local;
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
  assertWorthwhile(plan, local, context);
  if (context.previousPlanBlocks.length > 0 && haveSameBlocks(blocks, context.previousPlanBlocks)) {
    throw new PlanRejection("unchanged", "Claude returned the same schedule for an alternative request");
  }
  return plan;
}
