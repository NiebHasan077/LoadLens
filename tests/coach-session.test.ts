import assert from "node:assert/strict";
import test from "node:test";
import {
  appendCoachSessionMessages,
  coachTargetAfterAction,
  clearPlannerCoachSession,
  createCoachSessions,
  getCoachFixtureReply,
  newCoachRequest,
  reconcileCoachSelectedTarget,
  resolveCoachConversationTarget,
  reduceCoachSession,
} from "../lib/loadlens/coach-session.ts";
import type { CoachRequest, CoachSessionMessage } from "../lib/loadlens/coach-session.ts";
import type { ValidatedCoachAction } from "../lib/loadlens/coach-actions.ts";

test("keeps separate nonpersistent Weekly and Course Coach sessions", () => {
  const sessions = createCoachSessions();
  const withWeekly = {
    ...sessions,
    weekly: appendCoachSessionMessages(sessions.weekly, [{
      id: "weekly-1",
      role: "student",
      responseType: null,
      text: "What is my busiest day?",
    }]),
  };
  const withBoth = {
    ...withWeekly,
    courses: appendCoachSessionMessages(withWeekly.courses, [{
      id: "course-1",
      role: "student",
      responseType: null,
      text: "Explain this conflict.",
    }]),
  };
  assert.equal(withBoth.weekly.messages.length, 1);
  assert.equal(withBoth.courses.messages.length, 1);

  const cleared = clearPlannerCoachSession(withBoth, "weekly");
  assert.equal(cleared.weekly.messages.length, 0);
  assert.equal(cleared.courses.messages[0].text, "Explain this conflict.");
});

test("reconciles selected targets against the authoritative current calendar", () => {
  const selected = { id: "groceries", kind: "flexible-task" as const, name: "Groceries" };
  assert.deepEqual(
    reconcileCoachSelectedTarget(selected, [{
      id: "groceries",
      kind: "flexible-task",
      title: "Weekly grocery run",
    }]),
    { ...selected, name: "Weekly grocery run" },
  );
  assert.equal(reconcileCoachSelectedTarget(selected, []), null);
  assert.equal(reconcileCoachSelectedTarget(selected, [{
    id: "groceries",
    kind: "fixed-event",
    title: "Different item",
  }]), null);
});

test("derives the selected target from the result of a validated action", () => {
  const action = {
    planner: "courses",
    itemKind: "weekly-commitment",
    operation: "update",
    targetId: "research-shift",
    originalIndex: 0,
    before: null,
    after: {
      id: "research-shift",
      title: "Lab research",
      meetings: [{ day: 4, startMinute: 780, endMinute: 960 }],
      effort: "high",
      source: "student",
    },
  } as ValidatedCoachAction;
  assert.deepEqual(coachTargetAfterAction(action), {
    id: "research-shift",
    kind: "weekly-commitment",
    name: "Lab research",
  });
  assert.equal(coachTargetAfterAction({ ...action, after: null }), null);
});

test("resolves one safe conversational pronoun target from recent messages", () => {
  const items = [
    { id: "volunteer-sat", kind: "fixed-event" as const, title: "Community volunteering", editable: true },
    { id: "data-structures", kind: "fixed-event" as const, title: "Data Structures", editable: false },
  ];
  // Typed as full session messages, which is what the app passes in.
  const oneItemNamed: CoachSessionMessage[] = [
    { id: "student-1", role: "student", responseType: null, text: "Move Community volunteering." },
  ];
  const twoItemsNamed: CoachSessionMessage[] = [
    { id: "student-1", role: "student", responseType: null, text: "Compare Community volunteering and Data Structures." },
  ];
  assert.deepEqual(resolveCoachConversationTarget(
    null,
    "Move it to Sunday at 11 AM.",
    oneItemNamed,
    items,
  ), {
    id: "volunteer-sat",
    kind: "fixed-event",
    name: "Community volunteering",
  });
  assert.equal(resolveCoachConversationTarget(
    null,
    "Move it later.",
    twoItemsNamed,
    items,
  ), null);
});

test("keeps only the newest twenty total session messages", () => {
  const sessions = createCoachSessions();
  const messages = Array.from({ length: 23 }, (_, index) => ({
    id: `message-${index}`,
    role: index % 2 ? "coach" as const : "student" as const,
    responseType: index % 2 ? "answer" as const : null,
    text: `Message ${index}`,
  }));
  const session = appendCoachSessionMessages(sessions.weekly, messages);
  assert.equal(session.messages.length, 20);
  assert.equal(session.messages[0].id, "message-3");
  assert.equal(session.messages.at(-1)?.id, "message-22");
});

function answered(request: CoachRequest, text: string) {
  return {
    type: "reply" as const,
    request,
    message: { id: text, role: "coach" as const, responseType: "answer" as const, text },
    proposal: null,
  };
}

test("an answer counts only while its question is the one that the session waits for", () => {
  const question: CoachSessionMessage = { id: "student-1", role: "student", responseType: null, text: "What is my busiest day?" };
  const texts = (messages: readonly CoachSessionMessage[]) => messages.map((message) => message.text);
  const typed = { ...createCoachSessions().weekly, draft: question.text };

  const first = newCoachRequest();
  const asking = reduceCoachSession(typed, { type: "ask", request: first, question });
  assert.equal(asking.request, first);
  assert.equal(asking.draft, "");
  assert.deepEqual(texts(asking.messages), [question.text]);

  const done = reduceCoachSession(asking, answered(first, "Thursday."));
  assert.equal(done.request, null);
  assert.deepEqual(texts(done.messages), [question.text, "Thursday."]);
  // A question gets one answer: what comes for it later is dropped.
  assert.equal(reduceCoachSession(done, answered(first, "Friday.")), done);

  // The student takes the question back, asks it again, and has typed another one meanwhile.
  const stopped = reduceCoachSession(asking, answered(first, "Stopped."));
  const second = newCoachRequest();
  const again = reduceCoachSession({ ...stopped, draft: "And next week?" }, { type: "ask", request: second, question: null });
  assert.equal(again.draft, "And next week?");
  assert.equal(reduceCoachSession(again, answered(first, "Friday.")), again);
  assert.deepEqual(texts(reduceCoachSession(again, answered(second, "Thursday.")).messages), [question.text, "Stopped.", "Thursday."]);

  // A new conversation waits for nothing.
  const fresh = reduceCoachSession(asking, { type: "new-conversation" });
  assert.equal(fresh.request, null);
  assert.equal(reduceCoachSession(fresh, answered(first, "Thursday.")), fresh);
});

test("stores draft, selection, pending proposal, request, and undo only in session state", () => {
  const base = createCoachSessions().weekly;
  const selected = reduceCoachSession(base, {
    type: "select-target",
    target: { id: "groceries", kind: "flexible-task", name: "Groceries" },
  });
  const request = newCoachRequest();
  const waiting = reduceCoachSession(selected, { type: "ask", request, question: null });
  const drafted = reduceCoachSession(waiting, { type: "set-draft", draft: "Move it later" });
  const proposed = reduceCoachSession(drafted, {
    type: "set-proposal",
    proposal: {
      id: "fixture-proposal",
      requestedSummary: "Move it later",
      targetName: "Groceries",
      currentValue: "Tuesday afternoon",
      proposedValue: "Thursday afternoon",
      impact: "No new conflicts; Thursday becomes moderately busier.",
    },
  });
  const applied = reduceCoachSession(proposed, {
    type: "set-undo",
    undo: { id: "fixture-undo", label: "Undo Grocery preview" },
  });
  assert.equal(applied.selectedTarget?.name, "Groceries");
  assert.equal(applied.draft, "Move it later");
  assert.equal(applied.request, request);
  const pending = applied.pendingProposal;
  assert.ok(pending && "targetName" in pending, "expected the fixture proposal to be stored");
  assert.equal(pending.targetName, "Groceries");
  assert.equal(applied.undoOpportunity?.id, "fixture-undo");

  const fresh = createCoachSessions().weekly;
  assert.equal(fresh.messages.length, 0);
  assert.equal(fresh.pendingProposal, null);
  assert.equal(fresh.undoOpportunity, null);
});

test("fixture interpreter covers Answer, Clarification, Proposal, Limitation, and Error", () => {
  assert.equal(getCoachFixtureReply("What is my busiest day?", "weekly", null).type, "answer");
  assert.equal(getCoachFixtureReply("Move it later", "weekly", null).type, "clarification");
  assert.equal(getCoachFixtureReply("Move groceries later", "weekly", null).type, "change_proposal");
  assert.equal(getCoachFixtureReply("Change all my courses", "courses", null).type, "limitation");
  assert.equal(getCoachFixtureReply("Simulate an error", "weekly", null).type, "error");
  assert.equal(
    getCoachFixtureReply(
      "Move it later",
      "weekly",
      { id: "groceries", kind: "flexible-task", name: "Groceries" },
    ).type,
    "change_proposal",
  );
});
