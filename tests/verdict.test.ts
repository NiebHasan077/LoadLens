import assert from "node:assert/strict";
import test from "node:test";
import { withRoutines } from "../lib/loadlens/routines.ts";
import type { FeasibilityState, FixedEvent, FlexibleTask } from "../lib/loadlens/types.ts";
import { verdictOf } from "../lib/loadlens/verdict.ts";
import { at, DECEMBER_WEEK, event, MONDAY, task, THURSDAY, TUESDAY, WEDNESDAY, week } from "./helpers/december-week.ts";

test("a week fits only so far while a deadline of it waits for an estimate, and without work nothing is known", () => {
  const quiz = { id: "quiz", title: "Quiz", deadlineAt: at(WEDNESDAY, "17:00") };
  const project = { id: "project", title: "Project", deadlineAt: at("2027-01-08", "17:00") };
  const essay = task("essay", 60);
  const meals = withRoutines([], {}, DECEMBER_WEEK);
  const shift = event("shift", at(TUESDAY, "09:00"), at(TUESDAY, "12:00"));
  const verdict = (
    { events = [], tasks = [], waiting = [] }: { events?: FixedEvent[]; tasks?: FlexibleTask[]; waiting?: Array<typeof quiz> },
    feasibility: FeasibilityState = "feasible",
    from = at(MONDAY, "08:00"),
  ) => verdictOf({ ...week(tasks, events), waitingDeadlines: waiting }, { feasibility }, from);

  assert.equal(verdict({ tasks: [essay] }), "feasible");
  assert.equal(verdict({ tasks: [essay], waiting: [quiz] }), "feasible-so-far");
  // One that is due after the week, or over, says nothing about it.
  assert.equal(verdict({ tasks: [essay], waiting: [project] }), "feasible");
  assert.equal(verdict({ tasks: [essay], waiting: [quiz] }, "feasible", at(THURSDAY, "08:00")), "feasible");

  assert.equal(verdict({}), "not-known-yet");
  assert.equal(verdict({ events: meals }), "not-known-yet");
  assert.equal(verdict({ events: meals, waiting: [project] }), "not-known-yet");
  assert.equal(verdict({ events: [shift], waiting: [quiz] }), "not-known-yet");
  assert.equal(verdict({ events: [shift] }), "feasible");

  // What does not fit is known all the same.
  assert.equal(verdict({ events: [shift], waiting: [quiz] }, "infeasible"), "infeasible");
  assert.equal(verdict({ tasks: [essay], waiting: [quiz] }, "at-risk"), "at-risk");
});
