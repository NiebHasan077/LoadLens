import assert from "node:assert/strict";
import test from "node:test";
import {
  validateCourseCoachIntent,
} from "../lib/loadlens/coach-actions.ts";
import { buildCourseCoachContext } from "../lib/loadlens/coach-context.ts";
import {
  applyCourseCoachProposal,
  undoCourseCoachProposal,
} from "../lib/loadlens/coach-courses.ts";
import {
  emptyCoachChanges,
  type CoachProposalIntent,
} from "../lib/loadlens/coach-contracts.ts";
import type { CoachChangeProposal } from "../lib/loadlens/coach-response.ts";
import {
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "../lib/loadlens/course-planner.ts";
import { COACH_PROMPT_VERSION, COACH_SYSTEM_PROMPT } from "../lib/server/coach-prompt.ts";

function courseState() {
  return {
    selectedCourses: structuredClone(
      demoCourseSections.filter((course) => defaultSelectedCourseIds.includes(
        course.id as (typeof defaultSelectedCourseIds)[number],
      )),
    ),
    commitments: structuredClone(demoWeeklyCommitments),
  };
}

function proposalFor(
  state: ReturnType<typeof courseState>,
  intent: CoachProposalIntent,
): CoachChangeProposal {
  const action = validateCourseCoachIntent(state, intent);
  return {
    type: "change_proposal",
    message: intent.message,
    id: `proposal-${action.targetId}`,
    planner: "courses",
    baseStateFingerprint: buildCourseCoachContext(state).stateFingerprint,
    requestedSummary: intent.message,
    target: {
      id: action.targetId,
      kind: action.itemKind,
      displayName: action.before?.title ?? action.after?.title ?? "New commitment",
    },
    operation: action.operation,
    action,
    before: [],
    after: [],
    impact: [],
    warnings: [],
  };
}

test("moves every occurrence of one recurring commitment and deterministically undoes it", () => {
  const state = courseState();
  const proposal = proposalFor(state, {
    type: "change_proposal",
    message: "Move every TA office hours occurrence to 9 AM through 11 AM.",
    operation: "update",
    itemKind: "weekly-commitment",
    targetId: "ta-hours",
    changes: {
      ...emptyCoachChanges(),
      startMinute: 540,
      endMinute: 660,
    },
  });

  const applied = applyCourseCoachProposal(state, proposal);
  const changed = applied.nextState.commitments.find((item) => item.id === "ta-hours");
  assert.deepEqual(changed?.meetings, [
    { day: 0, startMinute: 540, endMinute: 660 },
    { day: 2, startMinute: 540, endMinute: 660 },
  ]);

  const beforeFacts = buildCourseCoachContext(state).facts;
  const afterFacts = buildCourseCoachContext(applied.nextState).facts;
  assert.equal(beforeFacts.find((fact) => fact.id === "courses.conflict-count")?.value, 0);
  assert.equal(afterFacts.find((fact) => fact.id === "courses.conflict-count")?.value, 2);
  // Next to other classes at nine, the same two hours no longer add as much to Monday.
  assert.notEqual(
    beforeFacts.find((fact) => fact.id === "courses.monday")?.value,
    afterFacts.find((fact) => fact.id === "courses.monday")?.value,
  );
  const restored = undoCourseCoachProposal(applied.nextState, applied.undoAction);
  assert.deepEqual(restored.commitments, state.commitments);
});

test("rejects a Course proposal after course selection or commitment state changes", () => {
  const state = courseState();
  const proposal = proposalFor(state, {
    type: "change_proposal",
    message: "Rename TA office hours.",
    operation: "update",
    itemKind: "weekly-commitment",
    targetId: "ta-hours",
    changes: { ...emptyCoachChanges(), title: "TA support hours" },
  });
  const changedState = {
    ...state,
    selectedCourses: state.selectedCourses.slice(1),
  };
  assert.throws(
    () => applyCourseCoachProposal(changedState, proposal),
    /stale/i,
  );
});

test("the Coach's example about the busiest day does not take it for the day with the most work", () => {
  assert.match(COACH_SYSTEM_PROMPT, /"message":"Monday is your busiest day\."/);
  assert.doesNotMatch(COACH_SYSTEM_PROMPT, /workload\."/);
});

test("no example of an answer says by a meal when something is, since no row below it has one", () => {
  assert.match(COACH_SYSTEM_PROMPT, /"message":"Thursday has your exam in the morning/);
  assert.doesNotMatch(COACH_SYSTEM_PROMPT, /"message":"[^"]*\b(?:lunch|dinner)\b/i);
});

test("Course Coach prompt explicitly refuses one-occurrence exceptions", () => {
  assert.equal(COACH_PROMPT_VERSION, "loadlens-coach-v20");
  assert.match(COACH_SYSTEM_PROMPT, /changes to an empty list/i);
  assert.doesNotMatch(COACH_SYSTEM_PROMPT, /"changes":\{/);
  assert.match(COACH_SYSTEM_PROMPT, /only one occurrence/i);
  assert.match(COACH_SYSTEM_PROMPT, /every occurrence together/i);
  assert.match(COACH_SYSTEM_PROMPT, /Course commitment proposal/i);
  assert.match(COACH_SYSTEM_PROMPT, /target ambiguity before applying permission/i);
  assert.match(COACH_SYSTEM_PROMPT, /new start and end time/i);
  assert.match(COACH_SYSTEM_PROMPT, /newest twenty conversation messages/i);
});
