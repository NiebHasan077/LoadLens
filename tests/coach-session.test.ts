import assert from "node:assert/strict";
import test from "node:test";
import {
  appendCoachSessionMessages,
  coachTargetAfterAction,
  createCoachSessions,
  newCoachRequest,
  reconcileCoachSelectedTarget,
  resolveCoachConversationTarget,
  reduceCoachSession,
} from "../lib/loadlens/coach-session.ts";
import type { CoachRequest, CoachSessionMessage } from "../lib/loadlens/coach-session.ts";
import { CHAT_SENTENCES } from "../lib/loadlens/coach-words.ts";
import type { ValidatedCoachAction } from "../lib/loadlens/coach-actions.ts";
import type { CoachChangeProposal } from "../lib/loadlens/coach-response.ts";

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

  const cleared = { ...withBoth, weekly: reduceCoachSession(withBoth.weekly, { type: "new-conversation" }) };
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

const ACTION = {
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

test("derives the selected target from the result of a validated action", () => {
  assert.deepEqual(coachTargetAfterAction(ACTION), {
    id: "research-shift",
    kind: "weekly-commitment",
    name: "Lab research",
  });
  assert.equal(coachTargetAfterAction({ ...ACTION, after: null }), null);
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

test("the student leaves out the course that Canvas puts behind a name", () => {
  const homework = (id: string, course: string) =>
    ({ id, kind: "waiting-deadline" as const, title: `Homework 3 [${course}]`, editable: true });
  const said = "Homework 3 takes me two hours.";
  assert.deepEqual(resolveCoachConversationTarget(null, said, [], [homework("math", "MATH 51")]), {
    id: "math", kind: "waiting-deadline", name: "Homework 3 [MATH 51]",
  });
  // Then two of them have one name, until one is called by its whole title.
  const both = [homework("math", "MATH 51"), homework("physics", "PHYS 41")];
  assert.equal(resolveCoachConversationTarget(null, said, [], both), null);
  const asked = [{ text: "How many hours do you expect to need for Homework 3 [PHYS 41]?" }];
  assert.equal(resolveCoachConversationTarget(null, "2", asked, both)?.id, "physics");
});

test("a name that holds another one means only itself", () => {
  const items = ["Essay", "Essay outline"].map((title) => ({ id: title, kind: "flexible-task" as const, title, editable: true }));
  const named = (message: string) => resolveCoachConversationTarget(null, message, [], items)?.id;
  assert.equal(named("Move the essay outline."), "Essay outline");
  assert.equal(named("Move the essay."), "Essay");
  assert.equal(named("Move the essay behind the essay outline."), undefined);
});

test("a name is one only as words of their own", () => {
  const named = (message: string, title: string, recent: string[] = []) => resolveCoachConversationTarget(
    null, message, recent.map((text) => ({ text })), [{ id: title, kind: "waiting-deadline" as const, title, editable: true }],
  )?.name;
  for (const [message, title] of [
    ["When am I available on Friday?", "Lab [CHEM 31]"],
    ["Finally, what is on Friday?", "Final [MATH 51]"],
    ["Can I start earlier on Tuesday?", "Art [HIST 10]"],
    ["Quiz 12 takes me an hour.", "Quiz 1 [BIO 201]"],
    ["Is there a прелаб?", "Лаб"],
  ] as const) assert.equal(named(message, title), undefined, message);
  for (const [message, title] of [
    ["Lab: an hour", "Lab [CHEM 31]"],
    ["Is the LAB's report due?", "Lab [CHEM 31]"],
    ["(Quiz 1) takes me an hour.", "Quiz 1 [BIO 201]"],
    ["How long is C++ (part 2)?", "C++ (part 2)"],
    ["When am I available for the lab?", "Lab [CHEM 31]"],
    // These scripts put no spaces between their words, or add to them.
    ["取消物理实验课", "物理实验"],
    ["물리실험을 옮겨 줘", "물리실험"],
  ] as const) assert.equal(named(message, title), title, message);

  // What LoadLens says after each change means none of the student's work.
  for (const [title, ...sentences] of [
    ["Proposal", `Dentist was deleted. ${CHAT_SENTENCES.applied.weekly}`, CHAT_SENTENCES.notApplied],
    ["Review [MATH 51]", CHAT_SENTENCES.applied.weekly],
    ["Week", CHAT_SENTENCES.undone.weekly],
  ] as const) {
    for (const sentence of sentences) {
      assert.equal(named("It takes me three hours.", title, [sentence]), undefined, `${title}: ${sentence}`);
      assert.equal(named("It takes me three hours.", title, [`What about the ${title}?`, sentence]), title);
    }
  }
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
    target: { id: "research-shift", kind: "weekly-commitment", name: "Lab research" },
  });
  const request = newCoachRequest();
  const waiting = reduceCoachSession(selected, { type: "ask", request, question: null });
  const drafted = reduceCoachSession(waiting, { type: "set-draft", draft: "Move it later" });
  const proposal: CoachChangeProposal = {
    type: "change_proposal",
    message: "Friday from 1 PM to 4 PM.",
    id: "proposal-research-shift",
    planner: "courses",
    baseStateFingerprint: "before",
    requestedSummary: "Move it later",
    target: { id: "research-shift", kind: "weekly-commitment", displayName: "Lab research" },
    operation: "update",
    action: ACTION,
    before: [],
    after: [],
    impact: [],
    warnings: [],
  };
  const proposed = reduceCoachSession(drafted, { type: "set-proposal", proposal });
  const undo = { id: "undo-research-shift", label: "Undo the change of Lab research" };
  const applied = reduceCoachSession(proposed, { type: "set-undo", undo });
  assert.equal(applied.selectedTarget?.name, "Lab research");
  assert.equal(applied.draft, "Move it later");
  assert.equal(applied.request, request);
  assert.equal(applied.pendingProposal, proposal);
  assert.equal(applied.undoOpportunity, undo);

  const fresh = createCoachSessions().weekly;
  assert.equal(fresh.messages.length, 0);
  assert.equal(fresh.pendingProposal, null);
  assert.equal(fresh.undoOpportunity, null);
});
