import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function component() {
  return readFile(new URL("../app/LoadLensApp.tsx", import.meta.url), "utf8");
}

function functionBody(source: string, name: string) {
  const match = new RegExp(`^( *)(?:async )?function ${name}\\(`, "m").exec(source);
  assert.ok(match, `${name} is missing`);
  const end = source.indexOf(`\n${match[1]}}\n`, match.index);
  assert.notEqual(end, -1, `${name} has no end`);
  return source.slice(match.index, end);
}

test("only the Plan with AI control starts an AI plan request", async () => {
  const source = await component();
  const enables = [...source.matchAll(/setAiPlanRequested\(true\)/g)];

  assert.equal(enables.length, 1);
  assert.match(functionBody(source, "requestAiPlan"), /setAiPlanRequested\(true\)/);
  assert.match(source, /onClick=\{requestAiPlan\}/);
});

test("the plan starts on the local scheduler with no AI request pending", async () => {
  const source = await component();

  assert.match(source, /useState<AiPlanState>\("idle"\)/);
  assert.match(source, /const \[aiPlanRequested, setAiPlanRequested\] = useState\(false\)/);
  assert.match(
    source,
    /useState<"deterministic" \| "claude">\("deterministic"\)/,
  );
});

test("restoring saved state and replanning never ask for an AI plan", async () => {
  const source = await component();

  assert.doesNotMatch(functionBody(source, "restoreSavedState"), /setAiPlanRequested/);
  assert.match(functionBody(source, "replan"), /setAiPlanRequested\(false\)/);
  assert.match(functionBody(source, "replan"), /setPlanSource\("deterministic"\)/);
});

test("the planning-method switch is gone and the engine is named on screen", async () => {
  const source = await component();

  assert.doesNotMatch(source, /PlanningMethod|planningMethod|Planning method/);
  assert.match(source, /"Local scheduler · constraints validated"/);
  assert.match(source, /"AI-generated · constraints validated"/);
  assert.doesNotMatch(source, /Validated fallback proposal/);
});

test("asking for another AI plan keeps the review of the AI plan on screen in state", async () => {
  const source = await component();
  const body = functionBody(source, "requestAiPlan");

  assert.doesNotMatch(body, /setClaudeExplanation|setClaudeQualityScore|setClaudeGenerationAttempts/);
  assert.match(source, /explanation && state !== "loading" \?/);
});
