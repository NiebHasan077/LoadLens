// A question to the Coach about a week, with a model that proposes a given change.

import assert from "node:assert/strict";
import type { WeeklyCoachState } from "../../lib/loadlens/coach-context.ts";
import type { CoachMessage } from "../../lib/loadlens/coach-contracts.ts";
import type { CoachSelectedTarget } from "../../lib/loadlens/coach-request.ts";
import type { CoachChangeProposal } from "../../lib/loadlens/coach-response.ts";
import { handleCoachRequest } from "../../lib/server/coach-handler.ts";
import { asCoachEnvelope } from "./coach-envelope.ts";

type Intent = { itemKind: string; operation: string; targetId: string; changes?: Record<string, unknown> };
type Question = {
  message: string;
  now: number;
  recentMessages?: CoachMessage[];
  selectedTarget?: CoachSelectedTarget | null;
  state: WeeklyCoachState;
};
type Reply = CoachChangeProposal | { type: "clarification" | "limitation"; message: string };

/** What the Coach answers when the model proposes `intent`, and the week as the model gets it. */
export async function coachReply(
  { changes = {}, ...intent }: Intent,
  { message, now, recentMessages = [], selectedTarget = null, state }: Question,
) {
  let payload = "";
  const body = { planner: "weekly", message, recentMessages, selectedTarget, state };
  const response = await handleCoachRequest(
    new Request("http://localhost/api/claude/coach", { method: "POST", body: JSON.stringify(body) }),
    {
      callClaude: async (call) => {
        payload = JSON.stringify(call.repeatedPayload);
        return asCoachEnvelope({ type: "change_proposal", message: "I can do that.", ...intent, changes });
      },
      admitAiRequest: async () => null,
      createId: (prefix) => `${prefix}-1`,
      now: () => now,
    },
  );
  assert.equal(response.status, 200);
  return { payload, result: await response.json() as Reply };
}

/** The proposal in the Coach's answer, which must be one. */
export async function coachProposal(...ask: Parameters<typeof coachReply>) {
  const { result } = await coachReply(...ask);
  assert.ok(result.type === "change_proposal", JSON.stringify(result));
  return result;
}
