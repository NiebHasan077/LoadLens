import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  SchedulingInput,
} from "../lib/loadlens/types.ts";

// T4: properties every plan must keep, checked on generated weeks. The
// generator is seeded, so a failure names the seed that replays it.
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const SLOT = 15 * 60_000;
const WEEK_SLOTS = 7 * 24 * 4;
const START = Date.parse("2026-09-14T05:00:00Z"); // Monday 00:00 in Chicago
const source = { kind: "manual", label: "Generated" } as const;

function generatedWeek(seed: number): SchedulingInput {
  const next = seeded(seed);
  const pick = (count: number) => Math.floor(next() * count);
  const at = (slot: number) => new Date(START + slot * SLOT).toISOString();
  const fixedEvents: FixedEvent[] = Array.from({ length: pick(10) }, (_, index) => {
    const start = pick(WEEK_SLOTS - 12);
    return {
      id: `event-${index}`,
      title: `Event ${index}`,
      startAt: at(start),
      endAt: at(start + 1 + pick(12)),
      category: "class",
      source,
    };
  });
  const availability: AvailabilityWindow[] = Array.from({ length: 7 }, (_, day) => {
    const opens = day * 96 + 28 + pick(12); // between 7 and 10 AM
    return {
      id: `window-${day}`,
      startAt: at(opens),
      endAt: at(opens + 24 + pick(32)), // 6 to 14 hours later
      preference: pick(2) === 0 ? "preferred" : "allowed",
    };
  });
  const tasks: FlexibleTask[] = Array.from({ length: 1 + pick(7) }, (_, index) => {
    const slots = 1 + pick(16);
    const earliest = pick(WEEK_SLOTS / 2);
    const deadline = Math.min(WEEK_SLOTS, earliest + slots + pick(WEEK_SLOTS));
    return {
      id: `task-${index}`,
      title: `Task ${index}`,
      earliestStartAt: at(earliest),
      deadlineAt: at(deadline),
      estimatedMinutes: slots * 15,
      priority: (["must", "should", "could"] as const)[pick(3)],
      splitting:
        pick(2) === 0
          ? { allowed: false }
          : { allowed: true, minimumBlockMinutes: 15 * (1 + pick(slots)) },
      source,
      estimateConfirmed: true,
    };
  });
  return {
    fixedEvents,
    tasks,
    availability,
    settings: {
      timezone: "America/Chicago",
      horizonStartAt: at(0),
      horizonEndAt: at(WEEK_SLOTS),
      capacityReservePercent: pick(30),
      defaultTravelBufferMinutes: 0,
      workRhythm: (["early-bird", "flexible", "night-owl"] as const)[pick(3)],
    },
  };
}

test("generated weeks never get overlapping blocks, blocks outside their windows, or lost or invented minutes", () => {
  let placedBlocks = 0;
  let unplacedTasks = 0;
  for (let seed = 1; seed <= 100; seed += 1) {
    const input = generatedWeek(seed);
    const plan = buildPlan(input);
    const blocks = plan.blocks.map((block) => ({
      ...block,
      start: Date.parse(block.startAt),
      end: Date.parse(block.endAt),
    }));
    const label = `seed ${seed}`;

    for (const [index, block] of blocks.entries()) {
      const task = input.tasks.find((candidate) => candidate.id === block.taskId);
      assert.ok(task, `${label}: block for unknown task ${block.taskId}`);
      assert.ok(block.start < block.end && block.start % SLOT === 0 && block.end % SLOT === 0, label);
      assert.ok(
        block.start >= Date.parse(task.earliestStartAt) && block.end <= Date.parse(task.deadlineAt),
        `${label}: ${block.id} is outside its task's window`,
      );
      for (let slot = block.start; slot < block.end; slot += SLOT) {
        assert.ok(
          input.availability.some(
            (window) => slot >= Date.parse(window.startAt) && slot + SLOT <= Date.parse(window.endAt),
          ),
          `${label}: ${block.id} is outside the available time`,
        );
      }
      for (const event of input.fixedEvents) {
        assert.ok(
          block.end <= Date.parse(event.startAt) || block.start >= Date.parse(event.endAt),
          `${label}: ${block.id} overlaps ${event.id}`,
        );
      }
      for (const other of blocks.slice(index + 1)) {
        assert.ok(
          block.end <= other.start || block.start >= other.end,
          `${label}: ${block.id} overlaps ${other.id}`,
        );
      }
    }

    let scheduledMinutes = 0;
    for (const task of input.tasks) {
      const own = blocks.filter((block) => block.taskId === task.id);
      const placed = own.reduce((sum, block) => sum + (block.end - block.start) / 60_000, 0);
      const remaining = plan.unscheduled
        .filter((work) => work.taskId === task.id)
        .reduce((sum, work) => sum + work.remainingMinutes, 0);
      assert.equal(placed + remaining, task.estimatedMinutes, `${label}: minutes of ${task.id}`);
      if (!task.splitting.allowed) assert.ok(own.length <= 1, `${label}: ${task.id} was split`);
      scheduledMinutes += placed;
    }
    assert.equal(plan.metrics.scheduledMinutes, scheduledMinutes, `${label}: scheduled minutes`);
    placedBlocks += blocks.length;
    unplacedTasks += plan.unscheduled.length;
  }
  // The generated weeks exercise both outcomes, so the checks above are not vacuous.
  assert.ok(placedBlocks > 100 && unplacedTasks > 10, `${placedBlocks} blocks, ${unplacedTasks} unplaced`);
});
