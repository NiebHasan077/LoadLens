import assert from "node:assert/strict";
import test from "node:test";
import { buildWeeklyCoachContext, namedItems, weeklyStateFingerprint } from "../lib/loadlens/coach-context.ts";
import type { WeeklyCoachState } from "../lib/loadlens/coach-context.ts";
import { resolveCoachConversationTarget } from "../lib/loadlens/coach-session.ts";
import { applyWeeklyCoachProposal, undoWeeklyCoachProposal } from "../lib/loadlens/coach-weekly.ts";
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
  { message = "Change it.", operation = "update", state = stateWith() } = {},
): Parameters<typeof coachReply> {
  return [{ changes, itemKind: "flexible-task", operation, targetId: REPORT.id }, { message, now: NOW, state }];
}

test("the Coach changes what the student has said of a task from their calendar", async () => {
  const state = stateWith();
  const proposal = await coachProposal(...change({
    earliestStartAt: at(TUESDAY, "09:00"),
    estimatedMinutes: 90,
    preferredLocation: "campus",
    priority: "should",
    splittingAllowed: false,
  }));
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
  const proposal = await coachProposal(...change({ ...repeated, estimatedMinutes: 180 }));
  assert.deepEqual(proposal.action.after, { ...REPORT, estimatedMinutes: 180 });
  assert.deepEqual((await coachReply(...change(repeated))).result, {
    type: "clarification",
    message: "Lab report is already like that. What should I change about it?",
  });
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
