import assert from "node:assert/strict";
import test from "node:test";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import { generatedWeek, SLOT } from "./helpers/generated-week.ts";

// T4: properties every plan must keep, checked on generated weeks. A failure
// names the seed that replays it.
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
