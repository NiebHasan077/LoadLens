import assert from "node:assert/strict";
import test from "node:test";
import {
  buildWeeklyCoachContext,
  namedItems,
  weeklyStateFingerprint,
  type WeeklyCoachState,
} from "../lib/loadlens/coach-context.ts";
import type { CoachMessage } from "../lib/loadlens/coach-contracts.ts";
import type { CoachChangeProposal } from "../lib/loadlens/coach-response.ts";
import { coachTargetAfterAction } from "../lib/loadlens/coach-session.ts";
import { applyWeeklyCoachProposal, undoWeeklyCoachProposal } from "../lib/loadlens/coach-weekly.ts";
import { taskWithEstimate } from "../lib/loadlens/estimate.ts";
import { waitingDeadlines, type WaitingDeadline } from "../lib/loadlens/later-work.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { handleCoachRequest } from "../lib/server/coach-handler.ts";
import { asCoachEnvelope } from "./helpers/coach-envelope.ts";
import { at, FRIDAY, MONDAY, SUNDAY, task, THURSDAY, TUESDAY, week } from "./helpers/december-week.ts";

// A deadline from a calendar or a syllabus waits until the student has said how
// long its work takes. They can say it to the Coach as well.

const NOW = Date.parse(at(MONDAY, "07:30"));

const REPORT: ImportedTaskDraft = {
  id: "imported-1",
  title: "Lab report",
  deadlineAt: at(FRIDAY, "23:59"),
  source: { kind: "calendar", label: "Calendar", externalId: "event-assignment-9", externalTime: at(FRIDAY, "23:59") },
  confirmationState: "estimate-needed",
};
const [WAITING] = waitingDeadlines([REPORT]);

function stateWith(waiting: WaitingDeadline[] = [WAITING]): WeeklyCoachState {
  const input = week([task("Essay", 120)]);
  return { ...input, plan: buildPlan(input), waitingDeadlines: waiting };
}

type Reply = CoachChangeProposal | { type: "clarification" | "limitation"; message: string };

/** What the Coach answers when the model proposes these changes to the lab report. */
async function reply(
  message: string,
  changes: Record<string, unknown>,
  { itemKind = "waiting-deadline", now = NOW, operation = "update", recentMessages = [], selected = REPORT.id, state = stateWith() }: {
    itemKind?: string;
    now?: number;
    operation?: string;
    recentMessages?: CoachMessage[];
    selected?: string | null;
    state?: WeeklyCoachState;
  } = {},
) {
  let payload = "";
  const selectedTarget = selected && { kind: "waiting-deadline", id: selected };
  const body = { planner: "weekly", message, recentMessages, selectedTarget, state };
  const response = await handleCoachRequest(
    new Request("http://localhost/api/claude/coach", { method: "POST", body: JSON.stringify(body) }),
    {
      callClaude: async (call) => {
        payload = JSON.stringify(call.repeatedPayload);
        return asCoachEnvelope({
          type: "change_proposal", message: "I can plan it.", operation, itemKind, targetId: REPORT.id, changes,
        });
      },
      admitAiRequest: async () => null,
      createId: (prefix) => `${prefix}-1`,
      now: () => now,
    },
  );
  assert.equal(response.status, 200);
  return { payload, result: await response.json() as Reply };
}

async function propose(...ask: Parameters<typeof reply>) {
  const { result } = await reply(...ask);
  assert.ok(result.type === "change_proposal", JSON.stringify(result));
  return result;
}

test("an estimate in the chat makes the task that the planner makes of it", async () => {
  const state = stateWith();
  const proposal = await propose("The lab report takes me three hours.", { estimatedMinutes: 180 });
  assert.deepEqual(proposal.action.after, taskWithEstimate(WAITING, { estimatedMinutes: 180, priority: "must" }, state.settings));
  assert.deepEqual(proposal.target, { id: REPORT.id, kind: "flexible-task", displayName: "Lab report" });
  assert.deepEqual(proposal.before, [{ label: "Status", value: "Waits for your estimate" }]);
  assert.deepEqual(proposal.after.map(({ label, value }) => `${label}: ${value}`), [
    "Name: Lab report",
    "Earliest start: Mon, Dec 21, 8:00 AM",
    "Deadline: Fri, Dec 25, 11:59 PM",
    "Duration: 3h",
    "Priority: Must do",
    "Can be split: Yes, into blocks of at least 1h",
    "Preferred location: Home",
  ]);
  // The week holds all of its work now.
  assert.deepEqual(proposal.impact.slice(0, 2).map(({ after, before, label }) => [label, before, after]), [
    ["Weekly feasibility", "Feasible so far", "Feasible"],
    ["Flexible work placed", "2h", "5h"],
  ]);

  // The model may take the deadline for a task.
  const asTask = await propose("The lab report takes me three hours.", { estimatedMinutes: 180 }, { itemKind: "flexible-task" });
  assert.deepEqual(asTask, proposal);
});

test("the deadline waits no longer once the student confirms, and Undo lets it wait again", async () => {
  const other = { ...WAITING, id: "imported-2", title: "Quiz" };
  const state = stateWith([WAITING, other]);
  const proposal = await propose("The lab report takes me 90 minutes.", { estimatedMinutes: 90 }, { state });
  const { nextState, undoAction } = applyWeeklyCoachProposal(state, proposal, NOW);
  assert.deepEqual(nextState.waitingDeadlines, [other]);
  // Work of less than two hours is one block.
  assert.deepEqual(nextState.tasks.map(({ id, splitting }) => [id, splitting.allowed]), [["Essay", true], [REPORT.id, false]]);
  assert.ok(nextState.plan.blocks.some(({ taskId }) => taskId === REPORT.id));

  const undone = undoWeeklyCoachProposal(nextState, undoAction, NOW);
  assert.deepEqual(undone.tasks, state.tasks);
  assert.deepEqual(undone.waitingDeadlines, [other, WAITING]);
  assert.equal(weeklyStateFingerprint(undone), weeklyStateFingerprint(state));
  // The student can go on about it.
  assert.deepEqual(coachTargetAfterAction(undoAction), { id: REPORT.id, kind: "waiting-deadline", name: "Lab report" });
});

test("a proposal goes stale when its deadline has gone, moved or got another name in the meantime", async () => {
  const state = stateWith();
  const proposal = await propose("The lab report takes me three hours.", { estimatedMinutes: 180 }, { state });
  for (const waitingNow of [[], [{ ...WAITING, deadlineAt: at(THURSDAY, "23:59") }], [{ ...WAITING, title: "Field report" }]]) {
    assert.throws(() => applyWeeklyCoachProposal({ ...state, waitingDeadlines: waitingNow }, proposal, NOW), /stale/);
  }
  // What else waits has nothing to do with it.
  const more = { ...state, waitingDeadlines: [{ ...WAITING, id: "imported-2" }, WAITING] };
  assert.equal(applyWeeklyCoachProposal(more, proposal, NOW).nextState.waitingDeadlines?.length, 1);
});

test("with the estimate the student can say how to plan the work, but not change what the calendar says", async () => {
  const { action } = await propose("It takes two hours in one go, on campus, from Tuesday at 9 AM. It is only a should.", {
    earliestStartAt: at(TUESDAY, "09:00"),
    estimatedMinutes: 120,
    preferredLocation: "campus",
    priority: "should",
    splittingAllowed: false,
  });
  assert.deepEqual(action.after, {
    ...taskWithEstimate(WAITING, { estimatedMinutes: 120, priority: "should" }, stateWith().settings),
    earliestStartAt: at(TUESDAY, "09:00"),
    preferredLocation: "campus",
    splitting: { allowed: false },
  });
  const blocks = await propose("An hour and a half, at least 30 minutes each time.", { estimatedMinutes: 90, minimumBlockMinutes: 30 });
  assert.deepEqual((blocks.action.after as { splitting?: unknown }).splitting, { allowed: true, minimumBlockMinutes: 30 });

  // A model that repeats the name and the deadline changes nothing.
  const repeated = { deadlineAt: REPORT.deadlineAt, estimatedMinutes: 120, title: "Lab report" };
  assert.equal((await propose("It takes two hours.", repeated)).action.after?.title, "Lab report");
  for (const changes of [{ title: "Report" }, { deadlineAt: at(SUNDAY, "12:00") }]) {
    assert.deepEqual((await reply("Change it. It takes two hours.", { estimatedMinutes: 120, ...changes })).result, {
      type: "limitation",
      message: "Lab report keeps the name and the deadline that it has in your calendar. To plan it, I only need to know how long it takes.",
    });
  }
  for (const [kind, sentence] of [
    ["syllabus", "Lab report comes from your syllabus, so the Coach cannot remove it. You can do that in the planner, under Before planning."],
    // Sample data stays.
    ["mock-canvas", "Lab report comes from Canvas, so the Coach cannot remove it."],
  ] as const) {
    const state = stateWith([{ ...WAITING, source: { kind, label: "Imported" } }]);
    const { result } = await reply("Delete the lab report.", {}, { operation: "delete", state });
    assert.deepEqual(result, { type: "limitation", message: sentence });
  }
});

test("how long the work takes comes from the student, and the Coach asks for it", async () => {
  const question = { type: "clarification", message: "How many hours do you expect to need for Lab report?" };
  const ASKED: CoachMessage[] = [
    { role: "student", text: "Plan the lab report." },
    { role: "coach", text: question.message },
  ];
  // The model gives a length that nobody has said, or none.
  for (const message of ["Plan the lab report.", "Plan it for the 24th.", "How long will Lab report 2 take?", "Plan it after my office hours."]) {
    assert.deepEqual((await reply(message, { estimatedMinutes: 120 })).result, question, message);
  }
  assert.deepEqual((await reply("It takes three hours, and it is a must.", { priority: "must" })).result, question);

  for (const message of ["3h", "It takes 3 hours.", "about 180 min", "three hours", "A couple of hours", "half an hour", "an hour and a half", "1.5 hrs", "a two-hour job"]) {
    assert.equal((await reply(message, { estimatedMinutes: 120 })).result.type, "change_proposal", message);
  }
  // A number alone answers the question, and nothing else.
  for (const [message, recentMessages, type] of [
    ["3", ASKED, "change_proposal"],
    ["Maybe two", ASKED, "change_proposal"],
    ["No idea", ASKED, "clarification"],
    ["3", [], "clarification"],
  ] as const) {
    assert.equal((await reply(message, { estimatedMinutes: 120 }, { recentMessages: [...recentMessages] })).result.type, type, message);
  }
  // The student has said it before the Coach asked for something else.
  const askedForName: CoachMessage[] = [
    { role: "student", text: "The report takes me two hours." },
    { role: "coach", text: "Do you mean Lab report or Field report?" },
  ];
  assert.equal((await reply("Lab report", { estimatedMinutes: 120 }, { recentMessages: askedForName })).result.type, "change_proposal");
  const elsewhere: CoachMessage[] = [
    { role: "student", text: "Make the essay two hours." },
    { role: "coach", text: "Essay was updated." },
  ];
  assert.equal((await reply("Plan the lab report too.", { estimatedMinutes: 120 }, { recentMessages: elsewhere })).result.type, "clarification");
  // It still holds when they wish for something else of the same work.
  for (const [said, coach] of [
    [["The lab report takes me two hours."], "I can plan it."],
    [["Plan the lab report.", "2"], "I can plan it."],
    [["It takes me two hours."], "I can plan Lab report."],
  ] as const) {
    const recentMessages: CoachMessage[] = said.flatMap((text, index) => [
      { role: "student", text },
      { role: "coach", text: index < said.length - 1 ? question.message : coach },
    ]);
    const { result } = await reply("Make it a should-do.", { estimatedMinutes: 120, priority: "should" }, { recentMessages });
    assert.equal(result.type, "change_proposal", said.join());
  }
  // A number in the name says nothing of the work.
  const thesis = stateWith([{ ...WAITING, title: "3-minute thesis" }]);
  assert.equal((await reply("Plan the 3-minute thesis.", { estimatedMinutes: 120 }, { state: thesis })).result.type, "clarification");
});

test("a length that no task can have is answered in the words of the task form", async () => {
  for (const [message, estimatedMinutes, answer] of [
    ["The lab report takes me 40 hours.", 2_400, "A task can take at most 1,440 minutes, which is 24 hours. Enter longer work as several tasks."],
    ["It takes me ten minutes.", 10, "Duration must be a positive multiple of 15 minutes."],
  ] as const) {
    assert.deepEqual((await reply(message, { estimatedMinutes })).result, { type: "clarification", message: answer });
  }
  const early = stateWith([{ ...WAITING, deadlineAt: at(MONDAY, "07:45") }]);
  assert.deepEqual((await reply("It takes me an hour.", { estimatedMinutes: 60 }, { state: early })).result, {
    type: "clarification",
    message: "Lab report is due before the first study hour of December 21–27, the week on screen, so there is no time for its work.",
  });
});

test("a student can name a deadline that waits until it is over, and both sides know the same ones", async () => {
  const state = stateWith([WAITING, { ...WAITING, id: "imported-2", title: "Reading log", deadlineAt: at(MONDAY, "17:00") }]);
  const named = (now: string) => namedItems(state, Date.parse(now))
    .flatMap(({ kind, title }) => kind === "waiting-deadline" ? [title] : []);
  const inContext = (now: string) => buildWeeklyCoachContext(state, Date.parse(now)).items
    .flatMap(({ kind, title }) => kind === "waiting-deadline" ? [title] : []);
  for (const [now, titles] of [
    [at(MONDAY, "07:30"), ["Reading log", "Lab report"]],
    [at(MONDAY, "16:45"), ["Reading log", "Lab report"]],
    [at(MONDAY, "17:00"), ["Lab report"]],
  ] as const) {
    assert.deepEqual(named(now).sort(), [...titles].sort(), now);
    assert.deepEqual(inContext(now), titles, now);
  }
  // The page may still hold one that is over. Nothing is planned for it.
  const over = stateWith([{ ...WAITING, deadlineAt: at(MONDAY, "17:00") }]);
  const { result } = await reply("It takes me an hour.", { estimatedMinutes: 60 }, {
    now: Date.parse(at(MONDAY, "17:00")), selected: null, state: over,
  });
  assert.equal(result.type, "clarification");
  assert.match(result.message, /^I could not safely match that request/);
});

test("the model learns that a deadline can get an estimate, and nothing of where it comes from", async () => {
  const { payload } = await reply("The lab report takes me three hours.", { estimatedMinutes: 180 });
  assert.ok(payload.includes('"kind":"waiting-deadline","editable":true'));
  assert.ok(!payload.includes("event-assignment-9"));

  // A page from before this sends no source, so its student enters the estimate in the planner.
  const { deadlineAt, id, title } = WAITING;
  const older = await reply("The lab report takes me three hours.", { estimatedMinutes: 180 }, {
    state: stateWith([{ id, title, deadlineAt }]),
  });
  assert.ok(older.payload.includes('"kind":"waiting-deadline","editable":false'));
  assert.equal(older.result.type, "limitation");
});
