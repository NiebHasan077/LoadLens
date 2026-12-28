import assert from "node:assert/strict";
import test from "node:test";
import { groundedAnswer } from "../lib/loadlens/coach-answer.ts";
import {
  buildWeeklyCoachContext,
  namedItems,
  weeklyStateFingerprint,
  type WeeklyCoachState,
} from "../lib/loadlens/coach-context.ts";
import type { CoachChangeProposal } from "../lib/loadlens/coach-response.ts";
import { coachTargetAfterAction, resolveCoachConversationTarget } from "../lib/loadlens/coach-session.ts";
import { applyWeeklyCoachProposal, undoWeeklyCoachProposal } from "../lib/loadlens/coach-weekly.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FixedEvent, SourceReference } from "../lib/loadlens/types.ts";
import { coachProposal, coachReply } from "./helpers/coach-proposal.ts";
import { at, DECEMBER_WEEK, event, FRIDAY, MONDAY, task, THURSDAY, TUESDAY, week } from "./helpers/december-week.ts";

// A class or a work shift stands in every week. The Coach tells one that does not take
// place this time from one that the student has given up.

const NOW = Date.parse(at(MONDAY, "07:30"));
const LAB: FixedEvent = {
  ...event("lab", at(THURSDAY, "10:00"), at(THURSDAY, "12:00")),
  title: "Biology lab",
  category: "class",
  location: "campus",
};
const SHIFT: FixedEvent = { ...event("shift", at(FRIDAY, "09:00"), at(FRIDAY, "12:00")), title: "Library shift", category: "work" };
const DENTIST = { ...event("dentist", at(TUESDAY, "14:00"), at(TUESDAY, "15:00")), title: "Dentist" };
const [LUNCH] = withRoutines([], {}, DECEMBER_WEEK);
const CALENDAR: SourceReference = { kind: "calendar", label: "Calendar" };
const UNIVERSITY: SourceReference = { kind: "mock-university", label: "Sample university schedule" };

function stateWith(events: FixedEvent[] = [LAB, SHIFT, DENTIST], cancelled: WeeklyCoachState["cancelled"] = []): WeeklyCoachState {
  const input = week([task("Essay", 120)], events);
  return { ...input, plan: buildPlan(input), waitingDeadlines: [], cancelled };
}

/** The state that a page of the version before sends, which cannot cancel anything. */
function olderState(): WeeklyCoachState {
  const { cancelled, ...state } = stateWith();
  assert.deepEqual(cancelled, []);
  return state;
}

/** The model proposes this for an item of the week. */
function propose(
  operation: string,
  targetId: string,
  { changes = {}, itemKind = "fixed-event", state = stateWith() }: { changes?: Record<string, unknown>; itemKind?: string; state?: WeeklyCoachState } = {},
): Parameters<typeof coachReply> {
  return [{ changes, itemKind, operation, targetId }, { message: "What about it?", now: NOW, state }];
}

function lines(fields: CoachChangeProposal["after"]) {
  return fields.map(({ label, value }) => `${label}: ${value}`);
}

test("the Coach cancels a class for this week alone, and Undo puts it back", async () => {
  const state = stateWith();
  const proposal = await coachProposal(...propose("cancel", "lab", { state }));
  assert.deepEqual(lines(proposal.before), [
    "Name: Biology lab",
    "Starts: Thu, Dec 24, 10:00 AM",
    "Ends: Thu, Dec 24, 12:00 PM",
    "Event type: Class",
    "Location: Campus",
  ]);
  assert.deepEqual(lines(proposal.after), ["Status: Canceled this time, back the week after"]);

  const { nextState, undoAction } = applyWeeklyCoachProposal(state, proposal, NOW);
  assert.deepEqual(nextState.fixedEvents, [SHIFT, DENTIST]);
  assert.deepEqual(nextState.cancelled, [{ id: LAB.id, title: LAB.title, startAt: LAB.startAt, endAt: LAB.endAt }]);
  const undone = undoWeeklyCoachProposal(nextState, undoAction, NOW);
  assert.deepEqual(undone.fixedEvents, state.fixedEvents);
  assert.deepEqual(undone.cancelled, []);
});

test("a class, a shift or a meal that the student has given up is deleted for good, and an event that happens once just deleted", async () => {
  const state = stateWith([LAB, SHIFT, DENTIST, LUNCH]);
  for (const [targetId, status] of [
    ["lab", "Deleted for good"],
    ["shift", "Deleted for good"],
    [LUNCH.id, "Deleted for good"],
    ["dentist", "Deleted"],
  ]) {
    const proposal = await coachProposal(...propose("delete", targetId, { state }));
    assert.deepEqual(lines(proposal.after), [`Status: ${status}`], targetId);
    assert.deepEqual(applyWeeklyCoachProposal(state, proposal, NOW).nextState.cancelled, []);
  }
});

test("to cancel what does not come back by itself is to delete it, and the Coach says so", async () => {
  const state = stateWith([LAB, DENTIST, LUNCH]);
  for (const [targetId, itemKind, title, status] of [
    ["dentist", "fixed-event", "Dentist", "Deleted"],
    ["Essay", "flexible-task", "Essay", "Deleted"],
    [LUNCH.id, "fixed-event", "Lunch", "Deleted for good"],
  ]) {
    const proposal = await coachProposal(...propose("cancel", targetId, { itemKind, state }));
    assert.equal(proposal.operation, "delete");
    // Whatever the model says of the week after.
    assert.equal(proposal.message, `Only a class or a work shift can be canceled for one week, so this deletes ${title}.`);
    assert.deepEqual(lines(proposal.after), [`Status: ${status}`]);
  }
});

test("a class from a calendar can be cancelled in the chat, and changed or removed only in the planner", async () => {
  const says = async (source: SourceReference, operation: string, changes = {}) => {
    const { result } = await coachReply(...propose(operation, "lab", { changes, state: stateWith([{ ...LAB, source }]) }));
    assert.equal(result.type, "limitation");
    return result.message;
  };
  const state = stateWith([{ ...LAB, source: CALENDAR }]);
  const proposal = await coachProposal(...propose("cancel", "lab", { state }));
  assert.deepEqual(lines(proposal.after), ["Status: Canceled this time, back the week after"]);
  assert.deepEqual(applyWeeklyCoachProposal(state, proposal, NOW).nextState.fixedEvents, []);

  assert.equal(
    await says(CALENDAR, "update", { title: "Lab" }),
    "Biology lab comes from your calendar, so the Coach cannot change it. You can do that in the planner.",
  );
  assert.equal(
    await says(CALENDAR, "delete"),
    "Biology lab comes from your calendar, so the Coach cannot remove it. You can do that in the planner.",
  );
  // Sample data can be changed in the planner, but neither deleted nor cancelled.
  assert.equal(
    await says(UNIVERSITY, "update", { title: "Lab" }),
    "Biology lab comes from the university, so the Coach cannot change it. You can do that in the planner.",
  );
  for (const operation of ["cancel", "delete"]) {
    assert.equal(await says(UNIVERSITY, operation), "Biology lab comes from the university, so the Coach cannot remove it.");
  }
});

test("the model learns what it can cancel and what is cancelled, and a page that cannot cancel stays as it was", () => {
  const events = [
    { ...LAB, source: CALENDAR },
    SHIFT,
    DENTIST,
    { ...LAB, id: "sample", source: UNIVERSITY },
    // A meal that the student has made a class of.
    { ...LUNCH, category: "class" as const },
  ];
  const gone = { id: "gone", title: "Statistics", startAt: "2026-12-22T15:00:00Z", endAt: "2026-12-22T16:00:00Z" };
  const state = stateWith(events, [gone]);
  const { items } = buildWeeklyCoachContext(state, NOW);
  assert.deepEqual(items.flatMap((item) => "canCancel" in item ? [[item.id, item.canCancel]] : []), [["lab", true], ["shift", true]]);
  assert.deepEqual(items.filter(({ id }) => id === "gone"), [{
    id: "gone",
    title: "Statistics",
    kind: "cancelled-event",
    editable: false,
    startAt: at(TUESDAY, "09:00"),
    endAt: at(TUESDAY, "10:00"),
  }]);

  const older = { ...state, cancelled: undefined };
  assert.deepEqual(
    buildWeeklyCoachContext(older, NOW).items,
    items.filter(({ id }) => id !== "gone").map((item) => {
      const { canCancel, ...rest } = item as typeof item & { canCancel?: true };
      assert.ok(canCancel === undefined || canCancel);
      return rest;
    }),
  );
  // Of the week itself nothing has changed, so an open proposal stays good.
  assert.equal(weeklyStateFingerprint(state), weeklyStateFingerprint(older));
});

test("a page of the version before cannot cancel a class, and the Coach does not delete it instead", async () => {
  const state = olderState();
  assert.deepEqual((await coachReply(...propose("cancel", "lab", { state }))).result, {
    type: "limitation",
    message: "This page is from before LoadLens could cancel Biology lab for one week. Reload the page, then ask again.",
  });
  // What happens once is deleted there as well.
  const proposal = await coachProposal(...propose("cancel", "dentist", { state }));
  assert.deepEqual(lines(proposal.after), ["Status: Deleted"]);
  assert.ok(!("cancelled" in applyWeeklyCoachProposal(state, proposal, NOW).nextState));
});

test("a cancelled class that takes place after all is put back, not added a second time", async () => {
  const { endAt, id, startAt } = LAB;
  const add = (changes: Record<string, unknown>, title = LAB.title) => coachReply(...propose("create", "none", {
    changes: { title: LAB.title, startAt, endAt, category: "class", location: "campus", ...changes },
    state: stateWith([SHIFT], [{ id, title, startAt, endAt }]),
  }));
  const putBack = (title: string) => ({
    type: "limitation",
    message: `${title} is canceled this time. When it takes place after all, put it back in the planner, in the list of what is canceled.`,
  });
  assert.deepEqual((await add({})).result, putBack("Biology lab"));
  assert.deepEqual((await add({ title: "biology lab" }, "Biology lab [BIO 201-A]")).result, putBack("Biology lab [BIO 201-A]"));
  // Even when only a part of it does.
  assert.deepEqual((await add({ endAt: at(THURSDAY, "11:00") })).result, putBack("Biology lab"));
  // Another name or another time is another event.
  for (const changes of [
    { title: "Study group" },
    { startAt: at(THURSDAY, "09:00"), endAt: startAt },
    { startAt: endAt, endAt: at(THURSDAY, "13:00") },
    { startAt: at(FRIDAY, "14:00"), endAt: at(FRIDAY, "16:00") },
  ]) {
    assert.equal((await add(changes)).result.type, "change_proposal", JSON.stringify(changes));
  }
});

test("what the student wants of a class that is cancelled this time begins with putting it back", async () => {
  const { endAt, id, startAt, title } = LAB;
  const state = stateWith([SHIFT], [{ id, title, startAt, endAt }]);
  const says = async (operation: string, changes = {}, itemKind = "fixed-event") => {
    const { result } = await coachReply(...propose(operation, id, { changes, itemKind, state }));
    assert.equal(result.type, "limitation");
    return result.message;
  };
  assert.equal(
    await says("delete"),
    "Biology lab is canceled this time. To give it up for good, first put it back in the planner, in the list of what is canceled, and then delete it.",
  );
  assert.equal(await says("cancel"), "Biology lab is canceled this time already.");
  assert.equal(
    await says("update", { location: "online" }),
    "Biology lab is canceled this time. When it takes place after all, put it back in the planner, in the list of what is canceled.",
  );
  // Another class of the same name is still in the week.
  const thursday = { ...LAB, id: "lab-friday", startAt: at(FRIDAY, "14:00"), endAt: at(FRIDAY, "16:00") };
  const both = stateWith([thursday], [{ id, title, startAt, endAt }]);
  assert.equal((await coachReply(...propose("delete", thursday.id, { state: both }))).result.type, "change_proposal");
});

test("an answer says of a cancelled class that it is, and when it would have been", () => {
  const gone = { id: "gone", title: "Chemistry 101", startAt: at(THURSDAY, "14:00"), endAt: at(THURSDAY, "15:00") };
  const context = buildWeeklyCoachContext(stateWith([LAB], [gone]), NOW);
  const { facts, message } = groundedAnswer(context, {
    type: "answer",
    message: "Your Chemistry 101 class on Thursday is canceled.",
    citedFactIds: [],
    citedItemIds: ["gone"],
  }, NOW);
  assert.deepEqual(facts, [{
    id: "items.Chemistry 101",
    label: "Chemistry 101",
    value: "Canceled: Thu, Dec 24, 2:00 PM to 3:00 PM",
  }]);
  // The number is part of its name.
  assert.equal(message, "Your Chemistry 101 class on Thursday is canceled.");
});

test("the student can speak of a cancelled class by its name", () => {
  const gone = { id: "gone", title: "Chemistry", startAt: at(THURSDAY, "14:00"), endAt: at(THURSDAY, "15:00") };
  assert.deepEqual(
    resolveCoachConversationTarget(null, "Does chemistry take place?", [{ text: "Essay" }], namedItems(stateWith([LAB], [gone]), NOW)),
    { id: "gone", kind: "cancelled-event", name: "Chemistry" },
  );
});

test("after one of two classes with one name is cancelled, the talk is about that one", async () => {
  const [tuesday, thursday] = [TUESDAY, THURSDAY].map((day, index) => ({
    ...LAB, id: `statistics-${index}`, title: "Statistics", startAt: at(day, "13:00"), endAt: at(day, "14:15"),
  }));
  const state = stateWith([tuesday, thursday]);
  const proposal = await coachProposal(...propose("cancel", tuesday.id, { state }));
  const { nextState, undoAction } = applyWeeklyCoachProposal(state, proposal, NOW);
  const [items, itemsBefore] = [nextState, state].map((week) => namedItems(week, NOW));
  const target = coachTargetAfterAction(proposal.action);
  assert.deepEqual(target, { id: tuesday.id, kind: "cancelled-event", name: "Statistics" });
  assert.deepEqual(resolveCoachConversationTarget(target, "It takes place after all.", [], items), target);
  const undone = coachTargetAfterAction(undoAction);
  assert.deepEqual(resolveCoachConversationTarget(undone, "Delete it.", [], itemsBefore), { ...target, kind: "fixed-event" });

  // The name alone can mean either of them, though only the other one is still in the week.
  assert.equal(resolveCoachConversationTarget(null, "Delete statistics.", [], items), null);
});
