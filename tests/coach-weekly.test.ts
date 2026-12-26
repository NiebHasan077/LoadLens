import assert from "node:assert/strict";
import test from "node:test";
import {
  validateWeeklyCoachIntent,
  type WeeklyCoachAction,
} from "../lib/loadlens/coach-actions.ts";
import { weeklyStateFingerprint } from "../lib/loadlens/coach-context.ts";
import {
  emptyCoachChanges,
  type CoachProposalIntent,
} from "../lib/loadlens/coach-contracts.ts";
import type { CoachChangeProposal } from "../lib/loadlens/coach-response.ts";
import {
  applyWeeklyCoachProposal,
  undoWeeklyCoachProposal,
} from "../lib/loadlens/coach-weekly.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { weekOf } from "../lib/loadlens/planner-week.ts";
import { planAt } from "../lib/loadlens/replan.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { Plan } from "../lib/loadlens/types.ts";
import { minutesOf } from "../lib/loadlens/scheduling-helpers.ts";
import { toZonedIso, weekDates } from "../lib/loadlens/zoned-time.ts";
import { at, DECEMBER_WEEK, task, WEDNESDAY, week } from "./helpers/december-week.ts";
import { demoWeekMovedTo } from "./helpers/moved-week.ts";

// The demo week is planned whole at any time.
const NOW = Date.parse("2026-12-23T21:07:00Z");

function weeklyState() {
  const scenario = createDemoScenario();
  return {
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
    plan: buildPlan({
      fixedEvents: scenario.fixedEvents,
      tasks: scenario.tasks,
      availability: scenario.availability,
      settings: scenario.settings,
    }),
  };
}

function proposalFor(
  state: ReturnType<typeof weeklyState>,
  intent: CoachProposalIntent,
  newItemId?: string,
): CoachChangeProposal {
  const action = validateWeeklyCoachIntent(state, intent, { newItemId });
  const displayName = action.before?.title ?? action.after?.title ?? "New item";
  return {
    type: "change_proposal",
    message: intent.message,
    id: `proposal-${action.targetId}`,
    planner: "weekly",
    baseStateFingerprint: weeklyStateFingerprint(state),
    requestedSummary: intent.message,
    target: {
      id: action.targetId,
      kind: action.itemKind,
      displayName,
    },
    operation: action.operation,
    action,
    before: [],
    after: [],
    impact: [],
    warnings: [],
  };
}

test("applies a validated Weekly task proposal, replans, and preserves an accepted plan as separate", () => {
  const original = weeklyState();
  const acceptedState = {
    ...original,
    plan: { ...original.plan, status: "accepted" as const },
  };
  const proposal = proposalFor(acceptedState, {
    type: "change_proposal",
    message: "Make Groceries two hours and a Must task.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: {
      ...emptyCoachChanges(),
      estimatedMinutes: 120,
      priority: "must",
    },
  });

  const applied = applyWeeklyCoachProposal(acceptedState, proposal, NOW);
  const changed = applied.nextState.tasks.find((task) => task.id === "groceries");
  assert.equal(changed?.estimatedMinutes, 120);
  assert.equal(changed?.priority, "must");
  assert.equal(applied.nextState.plan.status, "proposed");
  assert.equal(acceptedState.plan.status, "accepted");

  const restored = undoWeeklyCoachProposal(applied.nextState, applied.undoAction, NOW);
  assert.deepEqual(restored.tasks, acceptedState.tasks);
});

test("rejects a proposal when any current Weekly state changed after validation", () => {
  const state = weeklyState();
  const proposal = proposalFor(state, {
    type: "change_proposal",
    message: "Rename Groceries.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: { ...emptyCoachChanges(), title: "Weekly groceries" },
  });
  const changedState = {
    ...state,
    tasks: state.tasks.map((task) => task.id === "portfolio"
      ? { ...task, title: "Updated portfolio" }
      : task),
  };
  assert.throws(
    () => applyWeeklyCoachProposal(changedState, proposal, NOW),
    /stale/i,
  );
});

test("supports one manual fixed-event create, update, and delete with deterministic undo", () => {
  const state = weeklyState();
  const createProposal = proposalFor(state, {
    type: "change_proposal",
    message: "Add an advisor check-in.",
    operation: "create",
    itemKind: "fixed-event",
    targetId: null,
    changes: {
      ...emptyCoachChanges(),
      title: "Advisor check-in",
      startAt: "2026-09-18T10:00:00-05:00",
      endAt: "2026-09-18T10:30:00-05:00",
      category: "meeting",
      location: "online",
    },
  }, "coach-advisor-check-in");
  const created = applyWeeklyCoachProposal(state, createProposal, NOW);
  assert.ok(created.nextState.fixedEvents.some((event) => event.id === "coach-advisor-check-in"));

  const updateAction = validateWeeklyCoachIntent(created.nextState, {
    type: "change_proposal",
    message: "Move the advisor check-in.",
    operation: "update",
    itemKind: "fixed-event",
    targetId: "coach-advisor-check-in",
    changes: {
      ...emptyCoachChanges(),
      startAt: "2026-09-18T10:30:00-05:00",
      endAt: "2026-09-18T11:00:00-05:00",
    },
  });
  const updatedState = undoWeeklyCoachProposal(
    created.nextState,
    updateAction as WeeklyCoachAction,
    NOW,
  );
  assert.equal(
    updatedState.fixedEvents.find((event) => event.id === "coach-advisor-check-in")?.startAt,
    "2026-09-18T10:30:00-05:00",
  );

  const deleteAction = validateWeeklyCoachIntent(updatedState, {
    type: "change_proposal",
    message: "Delete the advisor check-in.",
    operation: "delete",
    itemKind: "fixed-event",
    targetId: "coach-advisor-check-in",
    changes: emptyCoachChanges(),
  });
  const deletedState = undoWeeklyCoachProposal(updatedState, deleteAction, NOW);
  assert.equal(deletedState.fixedEvents.some((event) => event.id === "coach-advisor-check-in"), false);
});

/** The demo week moved to this December in Chicago, as planned before it began. */
function decemberState() {
  const { input } = demoWeekMovedTo({ dates: weekDates("2026-12-21"), timeZone: "America/Chicago" });
  return { ...input, plan: buildPlan(input) };
}

function startedWork(plan: Plan, before: number) {
  return plan.blocks
    .filter((block) => Date.parse(block.startAt) < before)
    .map(({ taskId, startAt, endAt }) => ({ taskId, startAt, endAt }));
}

test("a change confirmed in the middle of the week keeps the work that has started", () => {
  const state = decemberState();
  const proposal = proposalFor(state, {
    type: "change_proposal",
    message: "Give Groceries more time.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: { ...emptyCoachChanges(), estimatedMinutes: 120 },
  });
  const wednesday = Date.parse("2026-12-23T15:07:00-06:00");
  const { nextState } = applyWeeklyCoachProposal(state, proposal, wednesday);
  assert.ok(startedWork(state.plan, wednesday).length > 3);
  assert.deepEqual(startedWork(nextState.plan, wednesday), startedWork(state.plan, wednesday));
  assert.deepEqual(nextState.plan, planAt(nextState, state.plan, wednesday));
});

test("undoing a deletion also brings back the deleted task's started work", () => {
  const state = decemberState();
  const exam = "db-exam-study";
  const proposal = proposalFor(state, {
    type: "change_proposal",
    message: "Drop the exam study.",
    operation: "delete",
    itemKind: "flexible-task",
    targetId: exam,
    changes: emptyCoachChanges(),
  });
  const wednesday = Date.parse("2026-12-23T15:07:00-06:00");
  const applied = applyWeeklyCoachProposal(state, proposal, wednesday);
  assert.equal(applied.nextState.plan.blocks.some((block) => block.taskId === exam), false);
  assert.ok(startedWork(state.plan, wednesday).some((block) => block.taskId === exam));

  const undone = undoWeeklyCoachProposal(
    applied.nextState,
    applied.undoAction,
    wednesday + 10 * 60_000,
    applied.removedBlocks,
  );
  assert.deepEqual(undone.tasks, state.tasks);
  // Ten minutes on, the block that began at 3:15 PM in the meantime counts as started too.
  assert.deepEqual(undone.plan.blocks.filter((block) => Date.parse(block.startAt) < wednesday).map(
    ({ taskId, startAt, endAt }) => ({ taskId, startAt, endAt }),
  ), startedWork(state.plan, wednesday));
  assert.deepEqual(undone.plan.unscheduled, []);
});

test("a late Undo counts a deleted task's started work only until other work took its place", () => {
  const window = { earliestStartAt: at(WEDNESDAY, "14:00"), deadlineAt: at(WEDNESDAY, "21:00") };
  const input = week([task("essay", 120, window), task("reading", 120, { ...window, priority: "should" })]);
  const state = { ...input, plan: buildPlan(input) };
  const minutes = (id: string, plan: Plan) => plan.blocks
    .filter((block) => block.taskId === id)
    .map((block) => [block.startAt, block.endAt].map((time) => toZonedIso(time, DECEMBER_WEEK.timeZone).slice(11, 16)));
  assert.deepEqual(minutes("essay", state.plan), [["14:00", "16:00"]]);

  const applied = applyWeeklyCoachProposal(state, proposalFor(state, {
    type: "change_proposal",
    message: "Drop the essay.",
    operation: "delete",
    itemKind: "flexible-task",
    targetId: "essay",
    changes: emptyCoachChanges(),
  }), Date.parse(at(WEDNESDAY, "14:06")));
  // The reading moves up, and the student works on it until the Undo.
  assert.deepEqual(minutes("reading", applied.nextState.plan)[0], ["14:15", "16:15"]);
  const { plan } = undoWeeklyCoachProposal(
    applied.nextState,
    applied.undoAction,
    Date.parse(at(WEDNESDAY, "15:40")),
    applied.removedBlocks,
  );
  assert.deepEqual(minutes("reading", plan), [["14:15", "16:15"]]);
  assert.deepEqual(minutes("essay", plan)[0], ["14:00", "14:15"]);
  assert.equal(minutesOf(plan.blocks.filter((block) => block.taskId === "essay")), 120);
});

test("routine exceptions can represent a deleted occurrence without recreating it", () => {
  const scenario = createDemoScenario();
  const lunchId = "routine-lunch-2026-09-14";
  const events = withRoutines(scenario.coreFixedEvents, { [lunchId]: null }, weekOf(scenario.settings));
  assert.equal(events.some((event) => event.id === lunchId), false);
});
