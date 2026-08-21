import assert from "node:assert/strict";
import test from "node:test";
import {
  explanationFactsFromPlan,
  parseExplanationFacts,
  parseExplanationOutput,
  parseTaskDraftOutput,
  type TaskDraftContext,
} from "../lib/loadlens/claude-contracts.ts";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { buildPlan } from "../lib/loadlens/scheduler.ts";

const context: TaskDraftContext = {
  timezone: "America/Chicago",
  horizonStartAt: "2026-09-14T08:00:00-05:00",
  horizonEndAt: "2026-09-20T21:00:00-05:00",
};

function rawDraft() {
  return {
    draft: {
      title: "Study for the database exam",
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadlineAt: "2026-09-17T09:30:00-05:00",
      estimatedMinutes: 180,
      priority: "must",
      splittingAllowed: true,
      minimumBlockMinutes: 60,
      preferredLocation: "home",
    },
    explicitFields: [
      "title",
      "deadlineAt",
      "estimatedMinutes",
      "priority",
      "splittingAllowed",
      "minimumBlockMinutes",
    ],
  };
}

test("nulls any task value Claude did not mark as explicitly stated", () => {
  const parsed = parseTaskDraftOutput(rawDraft(), context);
  assert.equal(parsed.draft.earliestStartAt, null);
  assert.equal(parsed.draft.preferredLocation, null);
  assert.deepEqual(parsed.missingFields, []);
});

test("requires student-owned scheduling fields instead of accepting guesses", () => {
  const value = rawDraft();
  value.explicitFields = ["title", "deadlineAt"];
  const parsed = parseTaskDraftOutput(value, context);

  assert.equal(parsed.draft.estimatedMinutes, null);
  assert.equal(parsed.draft.priority, null);
  assert.ok(parsed.missingFields.includes("estimatedMinutes"));
  assert.ok(parsed.missingFields.includes("priority"));
  assert.ok(parsed.missingFields.includes("splittingAllowed"));
});

test("rejects task dates outside the supplied planning horizon", () => {
  const value = rawDraft();
  value.draft.deadlineAt = "2026-10-01T10:00:00-05:00";
  assert.throws(
    () => parseTaskDraftOutput(value, context),
    /outside the planning horizon/,
  );
});

test("rejects Claude explanations containing numeric claims", () => {
  assert.throws(
    () =>
      parseExplanationOutput({
        verdict: "not-feasible",
        headline: "Capacity needs attention",
        summary: "There are 4 hours of required work left.",
        whyThisPlan: ["Required work has no valid placement before its deadline."],
        tradeoffs: [],
        nextStep: "Review the hard constraints before changing the plan.",
      }),
    /Invalid summary/,
  );
});

test("accepts a bounded, decision-neutral explanation", () => {
  const result = parseExplanationOutput({
    verdict: "not-feasible",
    headline: "Required work does not yet fit",
    summary: "Some must-do work remains unscheduled before its deadline.",
    whyThisPlan: ["Required work has no valid placement before its deadline."],
    tradeoffs: ["Protecting current constraints leaves required work without capacity."],
    nextStep: "Review which constraint you are willing to change before replanning.",
  }, "infeasible");
  assert.equal(result.tradeoffs.length, 1);
  assert.equal(result.whyThisPlan.length, 1);
});

test("rejects an LLM verdict that contradicts deterministic feasibility", () => {
  assert.throws(
    () =>
      parseExplanationOutput({
        verdict: "balanced",
        headline: "The plan needs review",
        summary: "Some required work remains without a valid placement.",
        whyThisPlan: ["A hard constraint prevents all required work from fitting."],
        tradeoffs: [],
        nextStep: "Review the current constraints before replanning.",
      }, "infeasible"),
    /Verdict contradicts deterministic feasibility/,
  );
});

test("explanation facts omit titles, dates, descriptions, and calendar events", () => {
  const scenario = createDemoScenario();
  const plan = buildPlan({
    fixedEvents: scenario.fixedEvents,
    tasks: scenario.tasks,
    availability: scenario.availability,
    settings: scenario.settings,
  });
  const priorities = new Map(scenario.tasks.map((task) => [task.id, task.priority]));
  const facts = explanationFactsFromPlan(
    plan,
    priorities,
    scenario.settings.capacityReservePercent,
  );
  const serialized = JSON.stringify(facts);

  assert.doesNotMatch(serialized, /Data Structures|Algorithms|Groceries|2026-/i);
  assert.deepEqual(parseExplanationFacts(facts), facts);
});

test("rejects contradictory plan facts before they reach Claude", () => {
  assert.throws(
    () =>
      parseExplanationFacts({
        feasibility: "feasible",
        capacityReservePercent: 20,
        metrics: {
          scheduledMinutes: 60,
          unscheduledMustMinutes: 60,
          unscheduledShouldMinutes: 0,
          unscheduledCouldMinutes: 0,
          reserveConsumedMinutes: 0,
          softPreferenceViolations: 0,
        },
        issueCodes: ["must-work-unscheduled"],
        unscheduled: [
          {
            priority: "must",
            remainingMinutes: 60,
            reason: "no-capacity-before-deadline",
          },
        ],
      }),
    /Feasibility state does not match/,
  );
});
