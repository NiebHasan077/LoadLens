import assert from "node:assert/strict";
import type { AiPlanRequestBody } from "../../lib/loadlens/ai-plan-request.ts";
import { prepareClaudeSchedule } from "../../lib/loadlens/claude-schedule.ts";
import type { SchedulingInput } from "../../lib/loadlens/types.ts";
import type { OpenApp } from "./browser-app.ts";

/**
 * The local plan, written in the shape the model must return when the student
 * wrote no wishes. `moves` gives blocks another start: the one in the local
 * plan, then the new one. `asked` is what a request says beside the week, such
 * as the local plan that the student had.
 */
export function validSchedule(
  input: SchedulingInput,
  moves: Record<string, string> = {},
  asked: Parameters<typeof prepareClaudeSchedule>[1] = {},
) {
  const newStarts = new Map(Object.entries(moves).map(([from, to]) => [Date.parse(from), to]));
  const prepared = prepareClaudeSchedule(input, asked);
  assert.ok(prepared.feasible, "the week can be planned");
  const { baseline, context } = prepared;
  const unusedBlocks = [...baseline.blocks];
  const placements = context.tasks.flatMap((task) =>
    task.requiredBlocks.map((requiredBlock) => {
      const matchingIndex = unusedBlocks.findIndex(
        (block) =>
          block.taskId === task.id &&
          (Date.parse(block.endAt) - Date.parse(block.startAt)) / 60_000 ===
            requiredBlock.durationMinutes,
      );
      assert.notEqual(matchingIndex, -1);
      const [{ startAt }] = unusedBlocks.splice(matchingIndex, 1);
      const start = Date.parse(startAt);
      const newStart = newStarts.get(start);
      newStarts.delete(start);
      const candidate = requiredBlock.candidateStartAts.find((option) => Date.parse(option) === start);
      assert.ok(candidate, "the local plan starts each block at one of its candidates");
      return { blockId: requiredBlock.id, startAt: newStart ?? candidate };
    }),
  );
  assert.deepEqual([...newStarts], [], "the local plan has a block at the start of every move");
  return { wishes: [] as object[], placements };
}

/** What the page has asked of Plan with AI so far, oldest first. */
export function planRequests(app: Pick<OpenApp, "requests"> | null | undefined): AiPlanRequestBody[] {
  assert.ok(app, "the provider was called before the app opened");
  return app.requests
    .filter(({ method, path }) => method === "POST" && path === "/api/claude/plan-proposal")
    .map(({ body }) => JSON.parse(body));
}

/** The model's answer to the last of them, as `validSchedule` writes it. */
export function answerToPage(app: Parameters<typeof planRequests>[0], moves: Record<string, string> = {}) {
  const asked = planRequests(app).at(-1);
  assert.ok(asked, "the provider was called without a plan request");
  return validSchedule(asked.input, moves, asked);
}

/** One wish as the model writes it down, with null for what its kind does not need. */
export function wishEntry(words: string, kind: string, fields: object = {}) {
  return { words, kind, dates: null, time: null, taskId: null, partOfDay: null, ...fields };
}
