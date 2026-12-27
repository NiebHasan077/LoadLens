import assert from "node:assert/strict";
import test from "node:test";
import { validateCourseCoachIntent, validateWeeklyCoachIntent } from "../lib/loadlens/coach-actions.ts";
import { buildCourseCoachContext, buildWeeklyCoachContext, type CoachFact } from "../lib/loadlens/coach-context.ts";
import { emptyCoachChanges, type CoachChanges, type CoachProposalIntent } from "../lib/loadlens/coach-contracts.ts";
import {
  courseChangeInWords,
  effectsInWords,
  factInWords,
  weeklyChangeInWords,
} from "../lib/loadlens/coach-words.ts";
import { demoCourseSections, demoWeeklyCommitments } from "../lib/loadlens/course-planner.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";
import type { SchedulingInput } from "../lib/loadlens/types.ts";
import { addDays } from "../lib/loadlens/zoned-time.ts";
import { at, event, FRIDAY, SUNDAY, task, WEDNESDAY, week } from "./helpers/december-week.ts";

function intent(
  itemKind: CoachProposalIntent["itemKind"],
  targetId: string | null,
  changes: Partial<CoachChanges> | null,
): CoachProposalIntent {
  return {
    type: "change_proposal",
    message: "Change one item.",
    operation: targetId === null ? "create" : changes === null ? "delete" : "update",
    itemKind,
    targetId,
    changes: { ...emptyCoachChanges(), ...changes },
  } as CoachProposalIntent;
}

/** The two sides of a card as one line for each field. */
function lines(change: { before: Array<{ label: string; value: string }>; after: Array<{ label: string; value: string }> } | null) {
  const line = ({ label, value }: { label: string; value: string }) => `${label}: ${value}`;
  return change && { before: change.before.map(line), after: change.after.map(line) };
}

test("a fact under an answer has the planner's name for it, and a length as people write one", () => {
  const read = (id: string, value: CoachFact["value"]) => {
    const { label, value: words } = factInWords({ id, label: "Named for the model", value });
    return `${label}: ${words}`;
  };
  assert.equal(read("weekly.feasibility", "at-risk"), "Weekly feasibility: At risk");
  assert.equal(read("weekly.feasibility", "infeasible"), "Weekly feasibility: Needs a change");
  assert.equal(read("weekly.feasibility", "feasible-so-far"), "Weekly feasibility: Feasible so far");
  assert.equal(read("weekly.feasibility", "not-known-yet"), "Weekly feasibility: Not known yet");
  assert.equal(read("weekly.waiting-count", 1), "Waiting for your estimate: 1 deadline");
  assert.equal(read("weekly.waiting-count", 2), "Waiting for your estimate: 2 deadlines");
  assert.equal(read("weekly.deadlines", ["Mon: Essay", "Tue: Lab"]), "Named for the model: Mon: Essay\nTue: Lab");
  assert.equal(read("weekly.next-deadline", []), "Next deadline: None");
  assert.equal(read("weekly.friday-list", ["Class", "Lab"]), "Named for the model: Class\nLab");
  assert.equal(read("courses.friday-list", []), "Named for the model: Nothing planned");
  assert.equal(read("weekly.friday-free", ["Morning", "Evening"]), "Named for the model: Morning\nEvening");
  assert.equal(read("weekly.friday-free", []), "Named for the model: No time left");
  assert.equal(read("weekly.breathing-room", 312), "Weekly breathing room: 5h 12m");
  assert.equal(read("weekly.unscheduled-must", 0), "Must-do unscheduled: 0m");
  assert.equal(read("weekly.peak-load", ["2h on Monday", "2h on Friday"]), "Most flexible work on one day: 2h on Monday and 2h on Friday");
  assert.equal(read("weekly.peak-load", []), "Most flexible work on one day: None");
  assert.equal(read("weekly.busiest-day", ["Tuesday", "Friday"]), "Busiest day: Tuesday and Friday");
  assert.equal(read("weekly.busiest-day", []), "Busiest day: None");
  assert.equal(
    read("weekly.issue-codes", ["fixed-event-overlap", "fixed-event-overlap", "must-work-unscheduled"]),
    "Planning issues: Events overlap and must-do work is unscheduled",
  );
  // A fact that needs no other words keeps its own.
  assert.equal(read("weekly.thursday", "Nothing planned."), "Named for the model: Nothing planned.");
  assert.equal(read("courses.selected-credits", 12), "Named for the model: 12");
});

test("no fact about a week or a course draft reads like the data behind it", () => {
  // Under way, with more work than fits, work that can wait, and two events at once.
  const input = week(
    [
      task("lab", 180, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "17:00") }),
      task("reading", 240, { earliestStartAt: at(FRIDAY, "15:00"), deadlineAt: at(FRIDAY, "17:00"), priority: "should" }),
      task("thesis", 6_000, { deadlineAt: at(addDays(SUNDAY, 5), "17:00"), priority: "could" }),
    ],
    [event("shift", at(WEDNESDAY, "16:00"), at(WEDNESDAY, "18:00")), event("call", at(WEDNESDAY, "17:00"), at(WEDNESDAY, "19:00"))],
  );
  const waitingDeadlines = [{ id: "quiz", title: "Quiz", deadlineAt: at(SUNDAY, "17:00") }];
  const { facts } = buildWeeklyCoachContext(
    { ...input, plan: buildPlan(input), waitingDeadlines }, Date.parse(at(WEDNESDAY, "12:00")),
  );
  const courses = buildCourseCoachContext({ selectedCourses: demoCourseSections.slice(0, 4), commitments: demoWeeklyCommitments });
  const lengths = [...facts, ...courses.facts].filter(({ label }) => /minutes/.test(label));
  assert.ok(lengths.length > 9, `only ${lengths.length} lengths`);
  assert.equal((facts.find(({ id }) => id === "weekly.issue-codes")?.value as string[]).length, 3);
  for (const fact of lengths) assert.match(factInWords(fact).value, /^(\d+h( \d+m)?|\d+m)$/, fact.id);
  for (const fact of [...facts, ...courses.facts]) {
    const { label, value } = factInWords(fact);
    assert.doesNotMatch(`${label}: ${value}`, /minutes|codes|at-risk|infeasible|-overlap|-unscheduled|-consumed|\d-\d\d|T\d\d:/, fact.id);
  }
});

test("of the effects, a card names the verdict and those that change", () => {
  const metric = (id: string, before: string | number, after: string | number) => ({ id, label: "Named by the code", before, after });
  assert.deepEqual(effectsInWords([
    metric("weekly.feasibility", "feasible", "feasible"),
    metric("weekly.breathing-room", 555, 555),
    metric("weekly.balance-gap", 150, 180),
  ]), [
    { id: "weekly.feasibility", label: "Weekly feasibility", before: "Feasible", after: "Feasible" },
    { id: "weekly.balance-gap", label: "Workload balance gap", before: "2h 30m", after: "3h" },
  ]);
});

test("the card of a week's item has its times in the week's zone, and of a change only what changes", () => {
  const scenario = createDemoScenario();
  const input: SchedulingInput = scenario;
  const state = { ...input, plan: buildPlan(input) };
  const now = Date.parse("2026-09-14T08:00:00-05:00");
  const card = (...parts: Parameters<typeof intent>) => lines(weeklyChangeInWords(
    validateWeeklyCoachIntent(state, intent(...parts), { newItemId: "new-item" }),
    state.settings.timezone,
    now,
  ));

  // The model may write a time in another zone.
  assert.deepEqual(
    card("flexible-task", "groceries", { deadlineAt: "2026-09-19T22:30:00Z", estimatedMinutes: 90, priority: "must" }),
    {
      before: ["Deadline: Sat, Sep 19, 6:00 PM", "Priority: Should do"],
      after: ["Deadline: Sat, Sep 19, 5:30 PM", "Priority: Must do", "Everything else: Stays as it is"],
    },
  );
  assert.equal(card("flexible-task", "groceries", { title: "Groceries", deadlineAt: "2026-09-19T23:00:00Z" }), null);
  assert.deepEqual(card("flexible-task", "db-exam-study", null), {
    before: [
      "Name: Study for Database Systems exam",
      "Earliest start: Mon, Sep 14, 8:00 AM",
      "Deadline: Thu, Sep 17, 9:30 AM",
      "Duration: 6h",
      "Priority: Must do",
      "Can be split: Yes, into blocks of at least 1h 30m",
      "Preferred location: Home",
    ],
    after: ["Status: Deleted"],
  });
  assert.deepEqual(card("flexible-task", "groceries", { splittingAllowed: true, minimumBlockMinutes: 45 })?.after[0],
    "Can be split: Yes, into blocks of at least 45m");
  assert.deepEqual(
    card("fixed-event", null, {
      title: "Gym",
      startAt: "2026-09-16T23:00:00-05:00",
      endAt: "2026-09-17T00:15:00-05:00",
      category: "personal",
      location: "off-campus",
    }),
    {
      before: ["Status: Not on the calendar"],
      after: [
        "Name: Gym",
        "Starts: Wed, Sep 16, 11:00 PM",
        "Ends: Thu, Sep 17, 12:15 AM",
        "Event type: Personal",
        "Location: Off campus",
      ],
    },
  );
});

test("the card of a weekly commitment writes its times as the Course Planner does", () => {
  const state = { selectedCourses: demoCourseSections.slice(0, 1), commitments: demoWeeklyCommitments };
  const card = (...parts: Parameters<typeof intent>) =>
    lines(courseChangeInWords(validateCourseCoachIntent(state, intent(...parts), { newItemId: "new-item" })));
  assert.deepEqual(card("weekly-commitment", "ta-hours", { startMinute: 900, endMinute: 1_020 }), {
    before: ["Weekly times: Mon/Wed · 2:00 PM–4:00 PM"],
    after: ["Weekly times: Mon/Wed · 3:00 PM–5:00 PM", "Everything else: Stays as it is"],
  });
  assert.deepEqual(card("weekly-commitment", "research-shift", null), {
    before: ["Name: Research shift", "Weekly times: Fri · 1:00 PM–4:00 PM", "Workload: High"],
    after: ["Status: Deleted"],
  });
});
