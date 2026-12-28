import assert from "node:assert/strict";
import test from "node:test";
import {
  buildWeeklyCoachContext,
  namedItems,
  weeklyStateFingerprint,
  type WeeklyCoachState,
} from "../lib/loadlens/coach-context.ts";
import type { CoachMessage } from "../lib/loadlens/coach-contracts.ts";
import { coachTargetAfterAction } from "../lib/loadlens/coach-session.ts";
import { applyWeeklyCoachProposal, undoWeeklyCoachProposal } from "../lib/loadlens/coach-weekly.ts";
import { taskWithEstimate } from "../lib/loadlens/estimate.ts";
import { waitingDeadlines, type WaitingDeadline } from "../lib/loadlens/later-work.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { coachProposal, coachReply } from "./helpers/coach-proposal.ts";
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

type Ask = {
  itemKind?: string;
  now?: number;
  operation?: string;
  recentMessages?: CoachMessage[];
  selected?: string | null;
  state?: WeeklyCoachState;
};

/** The model proposes these changes to the lab report, and the student has asked with `message`. */
function change(
  message: string,
  changes: Record<string, unknown>,
  { itemKind = "waiting-deadline", now = NOW, operation = "update", recentMessages, selected = REPORT.id, state = stateWith() }: Ask = {},
): Parameters<typeof coachReply> {
  return [
    { changes, itemKind, operation, targetId: REPORT.id },
    { message, now, recentMessages, selectedTarget: selected ? { kind: "waiting-deadline", id: selected } : null, state },
  ];
}
const reply = (...ask: Parameters<typeof change>) => coachReply(...change(...ask));
const propose = (...ask: Parameters<typeof change>) => coachProposal(...change(...ask));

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

const HOW_LONG = { type: "clarification", message: "How many hours do you expect to need for Lab report?" };

/** A chat in which the student has asked for a plan and the Coach has said this. */
function after(coach: string): CoachMessage[] {
  return [{ role: "student", text: "Plan the lab report." }, { role: "coach", text: coach }];
}

test("how long the work takes comes from the student, and the Coach asks for it", async () => {
  // The model gives a length that nobody has said, or none.
  for (const message of [
    "Plan the lab report.",
    "Plan it for the 24th.",
    "How long will Lab report 2 take?",
    "Plan it after my office hours.",
    "Plan the lab report, starting Tuesday at 9 AM.",
    "Plan it around my 3 hour shift on Friday.",
    "Plan the lab report in blocks of at least 45 minutes.",
  ]) {
    assert.deepEqual((await reply(message, { estimatedMinutes: 120 })).result, HOW_LONG, message);
  }
  assert.deepEqual((await reply("It takes three hours, and it is a must.", { priority: "must" })).result, HOW_LONG);
  // Or it takes the student's number for another one.
  for (const [message, estimatedMinutes] of [["The lab report takes me three hours.", 300], ["30 minutes", 1_440], ["2 to 3 hours", 600]] as const) {
    assert.deepEqual((await reply(message, { estimatedMinutes })).result, HOW_LONG, message);
  }

  for (const [message, estimatedMinutes] of [
    ["3h", 180],
    ["It takes about 180 min.", 180],
    ["A couple of hours", 120],
    ["half an hour", 30],
    ["an hour and a half", 90],
    ["fourteen hours", 840],
    ["2 to 3 hours", 150],
    // A task takes whole quarter hours.
    ["100 minutes", 105],
  ] as const) {
    const { result } = await reply(message, { estimatedMinutes });
    assert.ok(result.type === "change_proposal", message);
    assert.equal((result.action.after as FlexibleTask).estimatedMinutes, estimatedMinutes, message);
  }
  // A number in the name says nothing of the work.
  const thesis = stateWith([{ ...WAITING, title: "3-minute thesis" }]);
  assert.equal((await reply("Plan the 3-minute thesis.", { estimatedMinutes: 15 }, { state: thesis })).result.type, "clarification");
});

test("a number alone is a length when it answers how long, in whatever words the Coach has asked", async () => {
  const type = async (message: string, estimatedMinutes: number, recentMessages: CoachMessage[] = after(HOW_LONG.message)) =>
    (await reply(message, { estimatedMinutes }, { recentMessages })).result.type;
  for (const [message, estimatedMinutes] of [
    ["3", 180],
    ["Maybe two", 120],
    ["2-3", 150],
    ["90", 90],
    ["3 for the lab report", 180],
    ["3, thanks", 180],
    ["3, in one piece", 180],
    ["3, but not before Wednesday", 180],
    ["Three more hours", 180],
    ["2 hours for the data, 1 for the text", 180],
    ["I did an hour already, so 2", 120],
  ] as const) {
    assert.equal(await type(message, estimatedMinutes), "change_proposal", message);
  }
  assert.equal(await type("I did an hour already.", 60), "clarification");
  for (const message of ["No idea", "2 days", "I have 2 other deadlines first.", "Section 2 is done already", "3"]) {
    assert.equal(await type(message, 120), "clarification", message);
  }
  for (const question of [
    "About how much time do you expect it to take?",
    "How many study hours do you expect to need?",
    "What is your estimate for the lab report, in hours?",
    "Please tell me how many work hours it needs.",
  ]) {
    assert.equal(await type("3", 180, after(question)), "change_proposal", question);
  }
  assert.equal(await type("3", 180, after("Which lab report do you mean?")), "clarification");
  assert.equal(await type("3", 180, []), "clarification");
});

test("when the answer holds no length, the Coach asks again and says what one looks like", async () => {
  const says = async (recentMessages: CoachMessage[], state = stateWith()) =>
    (await reply("A lot", { estimatedMinutes: 300 }, { recentMessages, state })).result.message;
  const again = `${HOW_LONG.message} A number is enough, such as 2.5.`;
  assert.equal(await says(after(HOW_LONG.message)), again);
  assert.equal(await says(after(again)), again);
  assert.equal(await says([...after(HOW_LONG.message), { role: "coach", text: "You stopped this question." }]), HOW_LONG.message);
  assert.equal(await says(after("How many hours do you expect to need for Essay?")), HOW_LONG.message);
});

test("what the student has said of the work before still holds, and what they said of other work does not", async () => {
  // The Coach has only asked for something else since.
  const askedForName: CoachMessage[] = [
    { role: "student", text: "The report takes me two hours." },
    { role: "coach", text: "Which report do you mean?" },
  ];
  assert.equal((await reply("Lab report", { estimatedMinutes: 120 }, { recentMessages: askedForName })).result.type, "change_proposal");
  const elsewhere: CoachMessage[] = [
    { role: "student", text: "Make the essay two hours." },
    { role: "coach", text: "Essay was updated." },
  ];
  assert.equal((await reply("Plan the lab report too.", { estimatedMinutes: 120 }, { recentMessages: elsewhere })).result.type, "clarification");
  // The name of the work is no part of another word.
  const lab = stateWith([{ ...WAITING, title: "Lab" }]);
  for (const [said, type] of [["I am available two hours on Friday.", "clarification"], ["The lab takes me two hours.", "change_proposal"]] as const) {
    const recentMessages: CoachMessage[] = [{ role: "student", text: said }, { role: "coach", text: "Good to know." }];
    assert.equal((await reply("Plan it.", { estimatedMinutes: 120 }, { recentMessages, state: lab })).result.type, type, said);
  }
  // They wish for something else of the same work. Canvas puts the course behind its name, and the student does not.
  for (const title of ["Lab report", "Lab report [BIO 201-A]"]) {
    for (const [said, coach] of [
      [["The lab report takes me two hours."], "I can plan it."],
      [["Plan the lab report.", "2"], "I can plan it."],
      [["It takes me two hours."], "I can plan Lab report."],
    ] as const) {
      const recentMessages: CoachMessage[] = said.flatMap((text, index) => [
        { role: "student", text },
        { role: "coach", text: index < said.length - 1 ? HOW_LONG.message : coach },
      ]);
      const { result } = await reply("Make it a should-do.", { estimatedMinutes: 120, priority: "should" }, {
        recentMessages, state: stateWith([{ ...WAITING, title }]),
      });
      assert.equal(result.type, "change_proposal", `${title}: ${said.join()}`);
    }
  }
});

test("a new task with the name and the day of a deadline that waits is the estimate for it", async () => {
  const create = (
    changes: Record<string, unknown>,
    { message = "The lab report takes me three hours.", now = NOW, state = stateWith() } = {},
  ) => coachReply(
    {
      changes: {
        deadlineAt: at(FRIDAY, "23:59"),
        earliestStartAt: at(MONDAY, "08:00"),
        estimatedMinutes: 180,
        minimumBlockMinutes: 60,
        preferredLocation: "home",
        priority: "must",
        splittingAllowed: true,
        title: "Lab report",
        ...changes,
      },
      itemKind: "flexible-task",
      operation: "create",
      targetId: "none",
    },
    { message, now, state },
  );
  const estimate = await propose("The lab report takes me three hours.", { estimatedMinutes: 180 }, { selected: null });
  // Its deadline is the one of the calendar, whatever hour of that day the student or the model names.
  for (const changes of [{}, { title: "lab report " }, { deadlineAt: at(FRIDAY, "12:00") }, { deadlineAt: at(FRIDAY, "00:00") }]) {
    assert.deepEqual((await create(changes)).result, {
      ...estimate,
      message: "Lab report waits for your estimate already. This plans it, and its deadline stays as it is.",
    });
  }
  // Of two courses with such a report, the student has to say which one they mean.
  const ofTwoCourses = waitingDeadlines([
    { ...REPORT, title: "Lab report [BIO 201-A]" },
    { ...REPORT, id: "imported-2", title: "Lab report [CHEM 31]" },
  ]);
  for (const [title, state, displayName] of [
    ["Lab report", stateWith(ofTwoCourses.slice(0, 1)), "Lab report [BIO 201-A]"],
    ["Lab report [CHEM 31]", stateWith(ofTwoCourses), "Lab report [CHEM 31]"],
    ["Lab report", stateWith(ofTwoCourses), null],
  ] as const) {
    const { result } = await create({ title }, { state });
    if (displayName) assert.equal(result.type === "change_proposal" && result.target.displayName, displayName);
    else assert.match(result.message, /^I could not safely match that request/);
  }

  // It gets no other length than an estimate would.
  assert.deepEqual((await create({}, { message: "Add the lab report." })).result, HOW_LONG);
  // Another name or another day is other work, and so is what comes after the deadline.
  const isOver = { now: Date.parse(at(FRIDAY, "12:00")), state: stateWith([{ ...WAITING, deadlineAt: at(FRIDAY, "10:00") }]) };
  for (const [changes, options] of [
    [{ title: "Outline for the lab report" }],
    [{ deadlineAt: at(THURSDAY, "23:59") }],
    [{}, isOver],
  ] as const) {
    const { result } = await create(changes, options);
    assert.ok(result.type === "change_proposal");
    assert.equal(result.target.id, "coach-item-1");
  }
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
