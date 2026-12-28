import assert from "node:assert/strict";
import test from "node:test";
import { buildWeeklyCoachContext, namedItems, weeklyStateFingerprint } from "../lib/loadlens/coach-context.ts";
import type { WeeklyCoachState } from "../lib/loadlens/coach-context.ts";
import type { CoachMessage } from "../lib/loadlens/coach-contracts.ts";
import { resolveCoachConversationTarget } from "../lib/loadlens/coach-session.ts";
import { applyWeeklyCoachProposal, undoWeeklyCoachProposal } from "../lib/loadlens/coach-weekly.ts";
import { CHAT_SENTENCES } from "../lib/loadlens/coach-words.ts";
import { taskWithEstimate } from "../lib/loadlens/estimate.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, Plan, PlanMetrics, SourceReference } from "../lib/loadlens/types.ts";
import { coachProposal, coachReply } from "./helpers/coach-proposal.ts";
import { at, event, FRIDAY, MONDAY, SUNDAY, task, TUESDAY, week } from "./helpers/december-week.ts";

// A task whose deadline comes from a calendar or a syllabus. How long it takes and
// how it is planned are the student's to say, its name and its deadline are not.

const NOW = Date.parse(at(MONDAY, "07:30"));
const CALENDAR: SourceReference = {
  kind: "calendar",
  label: "Calendar",
  externalId: "event-assignment-9",
  externalTime: at(FRIDAY, "23:59"),
};
const REPORT = task("report", 120, { title: "Lab report", deadlineAt: at(FRIDAY, "23:59"), source: CALENDAR });

function stateWith(report: FlexibleTask = REPORT): WeeklyCoachState {
  const input = week([task("Essay", 120), report]);
  return { ...input, plan: buildPlan(input), waitingDeadlines: [] };
}

/** The model proposes these changes to the lab report. */
function change(
  changes: Record<string, unknown>,
  { message = "Change it.", operation = "update", recentMessages = [] as CoachMessage[], state = stateWith() } = {},
): Parameters<typeof coachReply> {
  return [{ changes, itemKind: "flexible-task", operation, targetId: REPORT.id }, { message, now: NOW, recentMessages, state }];
}

test("the Coach changes what the student has said of a task from their calendar", async () => {
  const state = stateWith();
  const proposal = await coachProposal(...change({
    earliestStartAt: at(TUESDAY, "09:00"),
    estimatedMinutes: 90,
    preferredLocation: "campus",
    priority: "should",
    splittingAllowed: false,
  }, { message: "It takes an hour and a half in one go, on campus, from Tuesday at 9 AM. It is only a should." }));
  assert.deepEqual(proposal.action.after, {
    ...REPORT,
    earliestStartAt: at(TUESDAY, "09:00"),
    estimatedMinutes: 90,
    preferredLocation: "campus",
    priority: "should",
    splitting: { allowed: false },
  });
  assert.deepEqual(proposal.after.map(({ label, value }) => `${label}: ${value}`), [
    "Earliest start: Tue, Dec 22, 9:00 AM",
    "Duration: 1h 30m",
    "Priority: Should do",
    "Can be split: No",
    "Preferred location: Campus",
    "Everything else: Stays as it is",
  ]);

  const { nextState, undoAction } = applyWeeklyCoachProposal(state, proposal, NOW);
  assert.deepEqual(nextState.tasks, [state.tasks[0], proposal.action.after]);
  assert.deepEqual(undoWeeklyCoachProposal(nextState, undoAction, NOW).tasks, state.tasks);
});

test("its name, its deadline and that it is there stay as its calendar has them, and the Coach says so", async () => {
  const says = async (changes: Record<string, unknown>, source: SourceReference = CALENDAR, operation = "update") => {
    const { result } = await coachReply(...change(changes, { operation, state: stateWith({ ...REPORT, source }) }));
    assert.equal(result.type, "limitation");
    return result.message;
  };
  const kept = "Lab report comes from your calendar, so the Coach cannot change its name or its deadline. You can do that in the planner.";
  assert.equal(await says({ title: "Report" }), kept);
  assert.equal(await says({ deadlineAt: at(SUNDAY, "12:00") }), kept);
  // Not even next to something that the Coach can change.
  assert.equal(await says({ deadlineAt: at(SUNDAY, "12:00"), estimatedMinutes: 180 }), kept);
  assert.equal(
    await says({}, { kind: "syllabus", label: "Syllabus" }, "delete"),
    "Lab report comes from your syllabus, so the Coach cannot remove it. You can do that in the planner.",
  );
  // The planner deletes no sample data either, but it can rename it.
  const sample: SourceReference = { kind: "mock-canvas", label: "Canvas" };
  assert.equal(await says({}, sample, "delete"), "Lab report comes from Canvas, so the Coach cannot remove it.");
  assert.equal(
    await says({ title: "Report" }, sample),
    "Lab report comes from Canvas, so the Coach cannot change its name or its deadline. You can do that in the planner.",
  );
});

test("a model that repeats the name and the deadline changes neither", async () => {
  const repeated = { deadlineAt: "2026-12-26T05:59:00Z", title: "Lab report" };
  const proposal = await coachProposal(...change({ ...repeated, estimatedMinutes: 180 }, { message: "It takes three hours." }));
  assert.deepEqual(proposal.action.after, { ...REPORT, estimatedMinutes: 180 });
  assert.deepEqual((await coachReply(...change(repeated))).result, {
    type: "clarification",
    message: "Lab report is already like that. What should I change about it?",
  });
});

test("a task gets another length only when the student has named it", async () => {
  const asked = "How many hours do you expect to need for Lab report in all?";
  // It takes two hours so far.
  for (const [message, estimatedMinutes, isSaid] of [
    ["The lab report takes me four hours.", 240, true],
    ["The lab report takes me four hours.", 600, false],
    ["I need more time for the lab report.", 240, false],
    ["I need an hour more for it.", 180, true],
    ["An hour less is enough.", 60, true],
    ["An hour less is enough.", 90, false],
    // The hour is neither the whole length nor one that has been done.
    ["I need an hour more for it.", 60, false],
    ["Give it an extra half hour.", 30, false],
    ["An hour less is enough.", 180, false],
    ["I did only an hour of it yesterday.", 60, false],
    ["I only did half of it.", 60, false],
    ["Set it to 3.", 180, true],
    ["Shorten the lab report to 45.", 45, true],
    ["The lab report needs 50% more time.", 180, true],
    ["Make it twice as long.", 240, true],
    ["Cut it in half.", 60, true],
    ["It takes three times as long.", 360, true],
    // "Three hours" is no "three hours more", and "half an hour" is not half of it.
    ["Make it three hours.", 300, false],
    ["Make it half an hour.", 60, false],
  ] as const) {
    for (const source of [CALENDAR, { kind: "manual", label: "Student entered" } as const]) {
      const { result } = await coachReply(...change({ estimatedMinutes }, { message, state: stateWith({ ...REPORT, source }) }));
      assert.equal(result.type, isSaid ? "change_proposal" : "clarification", message);
      if (!isSaid) assert.equal(result.message, asked);
    }
  }
  // A model that repeats the length changes nothing of it.
  const proposal = await coachProposal(...change({ estimatedMinutes: 120, priority: "should" }, { message: "It is only a should." }));
  assert.deepEqual(proposal.action.after, { ...REPORT, priority: "should" });
});

test("an hour more counts until the week has it, and not a second time", async () => {
  const asked = "How many hours do you expect to need for Lab report in all?";
  const says = async (estimatedMinutes: number, soFar: number, ...coach: string[]) => (await coachReply(...change({ estimatedMinutes, priority: "should" }, {
    message: "It is only a should.",
    recentMessages: [
      { role: "student", text: "I need an hour more for the lab report." },
      ...coach.map((text) => ({ role: "coach" as const, text })),
    ],
    state: stateWith({ ...REPORT, estimatedMinutes: soFar }),
  }))).result;
  // The card is still open, or the student has put it away.
  for (const coach of [["I can give it more time."], ["I can give it more time.", CHAT_SENTENCES.notApplied]]) {
    assert.equal((await says(180, 120, ...coach)).type, "change_proposal", coach.join(" "));
    assert.deepEqual(await says(60, 120, ...coach), { type: "clarification", message: asked });
  }
  for (const sentence of [`Lab report was updated. ${CHAT_SENTENCES.applied.weekly}`, CHAT_SENTENCES.undone.weekly]) {
    for (const wrong of [240, 60]) {
      assert.deepEqual(await says(wrong, 180, "I can give it more time.", sentence), { type: "clarification", message: asked }, sentence);
    }
  }
});

test("a corrected length is split as LoadLens would split it, unless the student has said how", async () => {
  const splitting = async (before: FlexibleTask, message: string, changes: Record<string, unknown>) => {
    const proposal = await coachProposal(...change(changes, { message, state: stateWith(before) }));
    return (proposal.action.after as FlexibleTask).splitting;
  };
  const estimated = (estimatedMinutes: number) =>
    taskWithEstimate(REPORT, { estimatedMinutes, priority: "must" }, stateWith().settings);
  const inBlocks: FlexibleTask["splitting"] = { allowed: true, minimumBlockMinutes: 60 };
  const inOnePiece: FlexibleTask["splitting"] = { allowed: false };
  assert.deepEqual(await splitting(estimated(60), "It takes six hours.", { estimatedMinutes: 360 }), inBlocks);
  assert.deepEqual(await splitting(estimated(60), "It takes two hours.", { estimatedMinutes: 120 }), inBlocks);
  assert.deepEqual(await splitting(estimated(180), "It takes 45 minutes.", { estimatedMinutes: 45 }), inOnePiece);
  assert.deepEqual(await splitting(estimated(180), "It takes four hours.", { estimatedMinutes: 240 }), inBlocks);
  assert.deepEqual(
    await splitting(estimated(60), "It takes three hours, in one go.", { estimatedMinutes: 180, splittingAllowed: false }),
    inOnePiece,
  );
  // What the student has chosen stays, as far as it goes with the new length.
  assert.deepEqual(await splitting({ ...estimated(180), splitting: inOnePiece }, "It takes four hours.", { estimatedMinutes: 240 }), inOnePiece);
  const inLongBlocks: FlexibleTask = { ...estimated(180), splitting: { allowed: true, minimumBlockMinutes: 90 } };
  assert.deepEqual(await splitting(inLongBlocks, "It takes an hour.", { estimatedMinutes: 60 }), inBlocks);
  // So does the splitting of a task that the student has entered.
  const own: FlexibleTask = { ...estimated(60), source: { kind: "manual", label: "Student entered" } };
  assert.deepEqual(await splitting(own, "It takes three hours.", { estimatedMinutes: 180 }), inOnePiece);
});

test("for a new day the Coach asks only from when on, as the deadline stays", async () => {
  const { result } = await coachReply(...change({ earliestStartAt: at(TUESDAY, "08:00") }, { message: "Move the lab report to Tuesday." }));
  assert.deepEqual(result, { type: "clarification", message: "What earliest start time should I set for Lab report on Tuesday?" });
});

test("the model learns that it may change such a task, but no event of a calendar", () => {
  const lab = { ...event("lab", at(TUESDAY, "09:00"), at(TUESDAY, "10:00")), source: CALENDAR };
  const input = week([REPORT], [lab]);
  const { items } = buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, NOW);
  const editable = Object.fromEntries(items.map(({ editable, id, kind }) => [kind === "scheduled-block" ? kind : id, editable]));
  assert.deepEqual(editable, { lab: false, report: true, "scheduled-block": false });
});

test("the name of such a task means the task, not one of its blocks", () => {
  const state = stateWith();
  assert.ok(state.plan.blocks.filter(({ taskId }) => taskId === REPORT.id).length > 0);
  assert.deepEqual(resolveCoachConversationTarget(null, "Make the lab report three hours.", [], namedItems(state, NOW)), {
    id: "report", kind: "flexible-task", name: "Lab report",
  });
});

test("a page of the version before makes the same fingerprint of a week", () => {
  // Such a page stays open when a new version goes online, and refuses a proposal with a fingerprint
  // that is not its own. So this one changes only together with a way for that page to go on.
  const input = week(
    [task("essay", 60), task("report", 60, { source: { kind: "calendar", label: "Calendar" } })],
    [{ ...event("lab", at(TUESDAY, "09:00"), at(TUESDAY, "10:00")), category: "class", source: { kind: "calendar", label: "Calendar" } }],
  );
  const metrics: PlanMetrics = {
    activeFlexibleDays: 0,
    availableMinutes: 0,
    dailyFlexibleAverageMinutes: 0,
    dailyFlexibleLoadSpreadMinutes: 0,
    peakDailyFlexibleMinutes: 0,
    reservedMinutes: 0,
    scheduledMinutes: 0,
    softPreferenceViolations: 0,
    unscheduledCouldMinutes: 0,
    unscheduledMustMinutes: 0,
    unscheduledShouldMinutes: 0,
    workRhythmViolations: 0,
  };
  const plan: Plan = {
    id: "plan-1",
    status: "proposed",
    generatedAt: input.settings.horizonStartAt,
    inputFingerprint: "input-1",
    blocks: [],
    unscheduled: [],
    feasibility: "feasible",
    metrics,
    issues: [],
  };
  assert.equal(weeklyStateFingerprint({ ...input, availability: [], plan }), "h5365d");
});
