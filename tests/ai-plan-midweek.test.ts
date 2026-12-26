import assert from "node:assert/strict";
import test from "node:test";
import { PlanRejection, prepareClaudeSchedule } from "../lib/loadlens/claude-schedule.ts";
import { comparePlans } from "../lib/loadlens/plan-comparison.ts";
import { isPlanOf } from "../lib/loadlens/plan-rules.ts";
import {
  blocksAhead,
  haveSameStart,
  localPlanFor,
  planAt,
  restOfWeek,
  withStarted,
} from "../lib/loadlens/replan.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { minutesOf } from "../lib/loadlens/scheduling-helpers.ts";
import type { Plan, SchedulingInput } from "../lib/loadlens/types.ts";
import { BUSIER_DAY_MINUTES } from "../lib/loadlens/wishes.ts";
import {
  at,
  event,
  FRIDAY,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { schedulerRuns, validSchedule, wishEntry } from "./helpers/schedule-reply.ts";

// An AI plan that a student asks for in the middle of a week: what the page
// asks, what the server accepts, and what the page then says about it.

const WORDS = "Keep Friday light";

/** What the page asks the server at `now`, with the plan on screen that the scheduler made. */
function asking(input: SchedulingInput, onScreen: Plan, now: number) {
  const rest = restOfWeek(input, onScreen, now);
  const local = localPlanFor(input, onScreen, onScreen, now);
  const localPlan = { blocks: blocksAhead(rest, local), unscheduled: local.unscheduled };
  return { local, request: { localPlan, started: rest.started, wishes: WORDS }, rest };
}

test("in any week and at any moment, an AI plan is held against the plan that the student had", () => {
  let accepted = 0;
  let busier = 0;
  for (let seed = 1; seed <= 120; seed += 1) {
    const input = generatedWeek(seed);
    const random = seeded(seed + 99);
    const pick = <Item>(items: readonly Item[]) => items[Math.floor(random() * items.length)];
    const onScreen = buildPlan(input);
    if (onScreen.blocks.length < 2) continue;
    const now = Date.parse(pick(onScreen.blocks).startAt) + Math.floor(random() * 90) * 60_000;
    const label = `seed ${seed} at ${new Date(now).toISOString()}`;

    const { local, request, rest } = asking(input, onScreen, now);
    assert.equal(local, onScreen, label);
    if (request.localPlan.blocks.length === 0) continue;
    const runs = schedulerRuns(rest.input, (week) => void prepareClaudeSchedule(week, request));
    assert.equal(runs, 0, `${label}: the server has no plan of its own`);
    const prepared = prepareClaudeSchedule(rest.input, request);
    if (!prepared.feasible) continue;

    // Every block stays where the calendar has it, so nothing has moved.
    const { placements } = validSchedule(rest.input, {}, request);
    const same = withStarted(rest, prepared.validate({ wishes: [], placements }));
    assert.deepEqual(comparePlans(input, same, local).moves, [], label);

    const required = prepared.context.tasks.flatMap(({ requiredBlocks }) => requiredBlocks);
    const days = prepared.context.wishes?.days.map(({ date }) => date) ?? [];
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const moved = structuredClone(placements);
      for (let count = 0; count < 3; count += 1) {
        const block = pick(moved);
        block.startAt = pick(required.find(({ id }) => id === block.blockId)!.candidateStartAts);
      }
      const kind = pick(["light-day", "free-day", "not-after"]);
      const wish = wishEntry(WORDS, kind, { dates: [pick(days)], time: kind === "not-after" ? "15:00" : null });
      let aiPlan: Plan;
      try {
        aiPlan = withStarted(rest, prepared.validate({ wishes: [wish], placements: moved }));
      } catch (error) {
        assert.ok(error instanceof PlanRejection, `${label}: ${error}`);
        continue;
      }
      accepted += 1;
      assert.ok(haveSameStart(input, onScreen, aiPlan, now), label);
      const { unscheduled } = aiPlan;
      assert.ok(isPlanOf(rest.input, { blocks: blocksAhead(rest, aiPlan), unscheduled }), label);

      const { localPlan, wishes: [{ localMinutes, minutes }] } = comparePlans(input, aiPlan, local);
      const [peak, localPeak] = [aiPlan, localPlan].map(({ metrics }) => metrics.peakDailyFlexibleMinutes);
      assert.ok(minutes <= localMinutes, `${label}: ${minutes} minutes against the wish, and ${localMinutes} before`);
      const allowed = minutes < localMinutes ? BUSIER_DAY_MINUTES : 0;
      assert.ok(peak <= localPeak + allowed, `${label}: ${peak} minutes on the busiest day, and ${localPeak} before`);
      if (peak > localPeak) busier += 1;
    }
  }
  assert.ok(accepted > 150 && busier > 5, `${accepted} plans accepted, ${busier} of them busier`);
});

test("blocks that are left of a task may be shorter than the scheduler would now make them", () => {
  // Tuesday has little time. Once 90 minutes of the essay are done, the student makes it longer, and
  // the 255 that are left cannot be blocks of 90 to 120.
  const events = [
    event("shift", at(TUESDAY, "08:00"), at(TUESDAY, "10:00")),
    event("trip", at(TUESDAY, "11:45"), at(TUESDAY, "22:00")),
  ];
  const essay = (minutes: number) => week([task("essay", minutes, {
    deadlineAt: at(THURSDAY, "20:00"),
    splitting: { allowed: true, minimumBlockMinutes: 90 },
  })], events);
  const before = buildPlan(essay(90));
  const input = essay(90 + 255);
  const onScreen = planAt(input, before, Date.parse(before.blocks[0].endAt));
  assert.deepEqual(onScreen.blocks.map((block) => minutesOf([block])), [90, 75, 105, 75]);

  // By Tuesday noon the scheduler would make two blocks of 90 of what is left.
  const { local, request, rest } = asking(input, onScreen, Date.parse(at(TUESDAY, "12:00")));
  assert.equal(local, onScreen);
  assert.deepEqual(rest.input.tasks[0].splitting, { allowed: true, minimumBlockMinutes: 90 });
  const prepared = prepareClaudeSchedule(rest.input, request);
  assert.ok(prepared.feasible);
  const [{ minimumBlockMinutes, requiredBlocks }] = prepared.context.tasks;
  assert.deepEqual(requiredBlocks.map(({ durationMinutes }) => durationMinutes), [105, 75]);
  assert.equal(minimumBlockMinutes, 75);
  const same = withStarted(rest, prepared.validate(validSchedule(rest.input, {}, request)));
  assert.deepEqual(comparePlans(input, same, local).moves, []);
});

test("work that has started counts in the busiest day that an AI plan may have", () => {
  // Three hours of lab are over by Wednesday 1:05 PM.
  const input = week([
    task("lab", 180, { earliestStartAt: at(WEDNESDAY, "08:00"), deadlineAt: at(WEDNESDAY, "13:00") }),
    task("essay", 240, { earliestStartAt: at(WEDNESDAY, "13:00"), deadlineAt: at(FRIDAY, "20:00") }),
    task("reading", 120, { earliestStartAt: at(WEDNESDAY, "13:00"), deadlineAt: at(FRIDAY, "20:00") }),
  ]);
  const onScreen = buildPlan(input);
  const { local, request, rest } = asking(input, onScreen, Date.parse(at(WEDNESDAY, "13:05")));
  const prepared = prepareClaudeSchedule(rest.input, { ...request, wishes: "Keep Friday free" });
  assert.ok(prepared.feasible);
  const { loadBalance, wishes } = prepared.context;
  assert.deepEqual(loadBalance.startedMinutes, [{ date: WEDNESDAY, minutes: 180 }]);
  assert.equal(loadBalance.maximumPeakMinutes, local.metrics.peakDailyFlexibleMinutes);
  assert.equal(wishes?.maximumPeakMinutes, local.metrics.peakDailyFlexibleMinutes + BUSIER_DAY_MINUTES);

  // Friday has two hours of the essay, and Thursday two of the reading. Wednesday has room for either.
  const freeFriday = (essay: string, reading: string) => prepared.validate({
    ...validSchedule(rest.input, { [at(FRIDAY, "09:00")]: essay, [at(THURSDAY, "11:00")]: reading }, request),
    wishes: [wishEntry("Keep Friday free", "free-day", { dates: [FRIDAY] })],
  });
  assert.throws(
    () => freeFriday(at(WEDNESDAY, "13:15"), at(WEDNESDAY, "15:15")),
    { reason: "balance", message: new RegExp(`${WEDNESDAY}=420`) },
  );
  const accepted = withStarted(rest, freeFriday(at(WEDNESDAY, "13:15"), at(THURSDAY, "11:00")));
  assert.equal(accepted.metrics.peakDailyFlexibleMinutes, 300);
});
