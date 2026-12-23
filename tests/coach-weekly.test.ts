import assert from "node:assert/strict";
import test from "node:test";
import {
  validateWeeklyCoachIntent,
  type WeeklyCoachAction,
} from "../lib/loadlens/coach-actions.ts";
import { buildWeeklyCoachContext } from "../lib/loadlens/coach-context.ts";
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
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";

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
    baseStateFingerprint: buildWeeklyCoachContext(state).stateFingerprint,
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

  const applied = applyWeeklyCoachProposal(acceptedState, proposal);
  const changed = applied.nextState.tasks.find((task) => task.id === "groceries");
  assert.equal(changed?.estimatedMinutes, 120);
  assert.equal(changed?.priority, "must");
  assert.equal(applied.nextState.plan.status, "proposed");
  assert.equal(acceptedState.plan.status, "accepted");

  const restored = undoWeeklyCoachProposal(applied.nextState, applied.undoAction);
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
    () => applyWeeklyCoachProposal(changedState, proposal),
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
  const created = applyWeeklyCoachProposal(state, createProposal);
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
  const deletedState = undoWeeklyCoachProposal(updatedState, deleteAction);
  assert.equal(deletedState.fixedEvents.some((event) => event.id === "coach-advisor-check-in"), false);
});

test("routine exceptions can represent a deleted occurrence without recreating it", () => {
  const scenario = createDemoScenario();
  const lunchId = "routine-lunch-2026-09-14";
  const events = withRoutines(scenario.coreFixedEvents, { [lunchId]: null }, weekOf(scenario.settings));
  assert.equal(events.some((event) => event.id === lunchId), false);
});
