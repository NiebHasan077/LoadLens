import assert from "node:assert/strict";
import test from "node:test";
import { prepareClaudeSchedule } from "../lib/loadlens/claude-schedule.ts";
import { buildWeeklyCoachContext } from "../lib/loadlens/coach-context.ts";
import { deadlinesLeftOut, draftsByDeadline, waitingDeadlines, workThatCanWait } from "../lib/loadlens/later-work.ts";
import { planAsOf } from "../lib/loadlens/replan.ts";
import { buildPlan, reserveConsumedMinutes } from "../lib/loadlens/scheduler.ts";
import type { FlexibleTask, ImportedTaskDraft, SchedulingInput } from "../lib/loadlens/types.ts";
import { at, DECEMBER_WEEK, event, MONDAY, SUNDAY, task, WEDNESDAY, week } from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { validSchedule } from "./helpers/schedule-reply.ts";

// The week is December 21 to 27, 2026, in Chicago, and leaves no time for work
// unless a test says so. The Monday after it is December 28.
const NEXT_MONDAY = "2026-12-28";
const retreat = DECEMBER_WEEK.dates.map((date) => event(`retreat-${date}`, at(date, "08:00"), at(date, "22:00")));
const DAY = 86_400_000;

/** The tasks that a week without any time leaves waiting, and those it calls missing. */
function sorted(tasks: FlexibleTask[]) {
  const input = week(tasks, retreat);
  const plan = buildPlan(input);
  assert.deepEqual(plan.blocks, []);
  const waiting = workThatCanWait(input, plan.unscheduled);
  const missing = plan.issues.flatMap(({ relatedIds }) => relatedIds);
  assert.equal(plan.feasibility, missing.some((id) => tasks.find((item) => item.id === id)?.priority === "must") ? "infeasible" : missing.length > 0 ? "at-risk" : "feasible");
  return { missing, waiting: [...waiting] };
}

test("work that is due after the week can wait, and the week still fits", () => {
  const due = { deadlineAt: at("2027-01-08", "17:00") };
  assert.deepEqual(sorted([task("paper", 600, due), task("notes", 600, { ...due, priority: "should" })]), {
    missing: [], waiting: ["paper", "notes"],
  });
  // Together they need more than the week after.
  const far = ["a", "b", "c"].map((id) => task(id, 1_440, { deadlineAt: at("2027-01-15", "23:59") }));
  assert.deepEqual(sorted(far).waiting, ["a", "b", "c"]);
});

test("must-do work leaves the reserve alone when it can wait, and takes it otherwise", () => {
  // Monday has 14 study hours, and the reserve keeps 3 of them.
  const planned = (...tasks: FlexibleTask[]) => {
    const plan = buildPlan(week(tasks, retreat.slice(1)));
    return [plan.feasibility, plan.metrics.scheduledMinutes, reserveConsumedMinutes(plan), plan.metrics.unscheduledMustMinutes];
  };
  const paper = (deadlineAt: string, minutes = 780) => task("paper", minutes, { deadlineAt });
  assert.deepEqual(planned(paper(at("2027-01-08", "17:00"))), ["feasible", 660, 0, 0]);
  // The week after has one free hour until 10 AM, which cannot hold the two that are left.
  assert.deepEqual(planned(paper(at(NEXT_MONDAY, "10:00"))), ["at-risk", 780, 120, 0]);
  const noon = at(NEXT_MONDAY, "12:00");
  assert.deepEqual(planned(paper(noon)), ["feasible", 660, 0, 0]);
  assert.deepEqual(planned(paper(at(SUNDAY, "21:00"))), ["at-risk", 780, 120, 0]);
  // An hour of the paper waits for one of the two hours until noon, so the slides cannot wait for both.
  assert.deepEqual(planned(paper(noon, 720), task("slides", 120, { deadlineAt: noon })), ["at-risk", 780, 120, 0]);
});

test("work that is due in the week cannot wait, not even until its last minute", () => {
  assert.deepEqual(sorted([task("lab", 60, { deadlineAt: at(SUNDAY, "21:00") }), task("quiz", 60, { deadlineAt: at(SUNDAY, "23:59"), priority: "should" })]), {
    missing: ["lab", "quiz"], waiting: [],
  });
});

test("work that is due soon after the week can wait only for half of the study hours until then", () => {
  // Monday has study hours from 8 AM to 10 PM.
  const due = (time: string) => ({ deadlineAt: at(NEXT_MONDAY, time) });
  assert.deepEqual(sorted([task("lab", 60, due("10:00"))]).waiting, ["lab"]);
  assert.deepEqual(sorted([task("lab", 75, due("10:00"))]).missing, ["lab"]);
  assert.deepEqual(sorted([task("lab", 60, due("08:00"))]).missing, ["lab"]);
  assert.deepEqual(sorted([task("lab", 420, due("23:59"))]).waiting, ["lab"]);
  assert.deepEqual(sorted([task("lab", 435, due("23:59"))]).missing, ["lab"]);
});

test("deadlines close together share the hours before them, the most important first", () => {
  const monday = { deadlineAt: at(NEXT_MONDAY, "23:59") };
  const tuesday = { deadlineAt: at("2026-12-29", "23:59") };
  assert.deepEqual(sorted([
    task("a", 240, { ...monday, priority: "should" }),
    task("b", 240, monday),
    task("c", 240, monday),
    task("d", 240, tuesday),
    task("e", 180, { ...monday, priority: "could" }),
  ]), { missing: ["c", "a"], waiting: ["b", "d", "e"] });
  // What is due later leaves the first day to what is due before it, but only while both fit.
  const due = (first: number, second: number, changes: Partial<FlexibleTask> = {}) =>
    sorted([task("later", second, tuesday), task("sooner", first, { ...monday, ...changes })]).missing;
  assert.deepEqual(due(420, 420), []);
  assert.deepEqual(due(420, 435), ["later"]);
  assert.deepEqual(due(420, 435, { priority: "should" }), ["sooner"]);
});

test("work that starts only after the week waits for it, however short its time is", () => {
  const exam = task("exam", 480, { deadlineAt: at(NEXT_MONDAY, "17:00") });
  assert.deepEqual(sorted([exam]).missing, ["exam"]);
  // Monday then holds more than it can, which says nothing about the days after it.
  const paper = task("paper", 600, { deadlineAt: at("2027-01-08", "17:00") });
  assert.deepEqual(sorted([{ ...exam, earliestStartAt: at(NEXT_MONDAY, "08:00") }, paper]).waiting, ["exam", "paper"]);
});

test("a week under way is judged by the same rule", () => {
  const input = week([
    task("paper", 600, { deadlineAt: at("2027-01-08", "17:00") }),
    task("lab", 60, { deadlineAt: at(SUNDAY, "17:00") }),
  ], retreat);
  const asOf = planAsOf(input, buildPlan(input), Date.parse(at(WEDNESDAY, "10:07")));
  assert.deepEqual(asOf.issues.map(({ code, minutes, relatedIds }) => [code, minutes, relatedIds]), [
    ["must-work-unscheduled", 60, ["lab"]],
  ]);
  assert.equal(asOf.metrics.unscheduledMustMinutes, 60);
});

test("the Coach is told how much can wait, and only then", () => {
  const facts = (tasks: FlexibleTask[]) => {
    const input = week(tasks, retreat);
    return buildWeeklyCoachContext({ ...input, plan: buildPlan(input) }, Date.parse(at(MONDAY, "08:00"))).facts;
  };
  const lab = task("lab", 60);
  const paper = task("paper", 600, { deadlineAt: at("2027-01-08", "17:00") });
  const fact = (id: string, tasks: FlexibleTask[]) => facts(tasks).find((item) => item.id === id)?.value;
  assert.deepEqual([fact("weekly.unscheduled-must", [lab, paper]), fact("weekly.can-wait", [lab, paper])], [60, 600]);
  assert.deepEqual([fact("weekly.unscheduled-must", [lab]), fact("weekly.can-wait", [lab])], [60, undefined]);
});

test("the AI can plan a week whose other must-do work can wait", () => {
  const input = week([
    task("paper", 1_440, { deadlineAt: at("2027-01-08", "17:00") }),
    task("lab", 120, { deadlineAt: at(MONDAY, "21:00") }),
  ], retreat.slice(1));
  const baseline = buildPlan(input);
  const [{ remainingMinutes }] = baseline.unscheduled;
  const prepared = prepareClaudeSchedule(input);
  assert.ok(prepared.feasible);
  assert.deepEqual(prepared.context.tasks.map(({ id, targetScheduledMinutes }) => [id, targetScheduledMinutes]), [
    ["paper", 1_440 - remainingMinutes],
    ["lab", 120],
  ]);
  const plan = prepared.validate(validSchedule(input));
  assert.deepEqual(plan.unscheduled, [{ ...baseline.unscheduled[0], remainingMinutes }]);
  assert.equal(plan.feasibility, "feasible");
  assert.equal(plan.metrics.unscheduledMustMinutes, 0);
});

test("whatever the week, each minute without a place is either missing or waits", () => {
  let waits = 0;
  let missing = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = seeded(seed);
    const generated = generatedWeek(seed);
    const input: SchedulingInput = {
      ...generated,
      tasks: generated.tasks.map((item): FlexibleTask => ({
        ...item,
        estimatedMinutes: 1_440,
        splitting: { allowed: true, minimumBlockMinutes: 15 },
        deadlineAt: random() < 0.3
          ? item.deadlineAt
          : new Date(Date.parse(generated.settings.horizonEndAt) + random() * 14 * DAY).toISOString(),
      })),
    };
    const { metrics, unscheduled } = buildPlan(input);
    const waiting = workThatCanWait(input, unscheduled);
    const minutes = (items: typeof unscheduled) => items.reduce((total, item) => total + item.remainingMinutes, 0);
    const counted = metrics.unscheduledMustMinutes + metrics.unscheduledShouldMinutes + metrics.unscheduledCouldMinutes;
    assert.equal(minutes(unscheduled.filter(({ taskId }) => !waiting.has(taskId))), counted, `seed ${seed}`);
    waits += waiting.size;
    missing += unscheduled.length - waiting.size;
    for (const item of input.tasks) {
      const isDueInWeek = Date.parse(item.deadlineAt) <= Date.parse(input.settings.horizonEndAt);
      assert.ok(!isDueInWeek || !waiting.has(item.id), `seed ${seed}: ${item.id}`);
    }
  }
  assert.ok(waits > 20 && missing > 20, `${waits} wait, ${missing} are missing`);
});

const draft = (id: string, deadlineAt?: string): ImportedTaskDraft =>
  ({ id, title: id, deadlineAt, source: { kind: "syllabus", label: "Syllabus" }, confirmationState: "estimate-needed" });

test("deadlines without an estimate stand in order, and those after the next week apart", () => {
  const drafts = [
    draft("essay", at("2027-03-01", "17:00")),
    draft("quiz", at("2027-01-03", "23:59")),
    draft("lab", at("2027-01-04", "00:00")),
    draft("undated"),
    draft("reading", at(WEDNESDAY, "09:00")),
  ];
  const ids = (some: ImportedTaskDraft[]) => some.map(({ id }) => id);
  const { lastDay, later, soon } = draftsByDeadline(drafts, week([]).settings);
  assert.deepEqual([lastDay, ids(soon), ids(later)], ["2027-01-03", ["undated", "reading", "quiz"], ["lab", "essay"]]);
});

test("a plan leaves out the deadlines of its week that have no estimate, until they are over", () => {
  const { settings } = week([]);
  const drafts = [at(MONDAY, "09:00"), at(WEDNESDAY, "23:59"), at(SUNDAY, "23:59"), at(NEXT_MONDAY, "00:00"), undefined]
    .map((deadlineAt, index) => draft(`draft-${index}`, deadlineAt));
  assert.equal(deadlinesLeftOut(drafts, settings, settings.horizonStartAt), 3);
  assert.equal(deadlinesLeftOut(drafts, settings, at(MONDAY, "09:00")), 2);
  assert.equal(deadlinesLeftOut(drafts, settings, at(SUNDAY, "23:59")), 0);
});

test("the Coach gets what makes a task of a deadline without an estimate, and no deadline without a time", () => {
  const essay = draft("essay", at("2027-03-01", "17:00"));
  assert.deepEqual(waitingDeadlines([essay, draft("undated")]), [
    { id: "essay", title: "essay", deadlineAt: at("2027-03-01", "17:00"), source: essay.source },
  ]);
});
