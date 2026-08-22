import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("offers deletion for student-created Weekly Planner tasks and replans", async () => {
  const component = await readFile(
    new URL("../app/LoadLensApp.tsx", import.meta.url),
    "utf8",
  );

  assert.match(
    component,
    /const canDeleteTask = target\.kind === "task" && target\.task\.source\.kind === "manual";/,
  );
  assert.match(component, /onClick=\{\(\) => onDeleteTask\(target\.task\.id\)\}/);
  assert.match(component, />\s*Delete task\s*<\/button>/);
  assert.match(
    component,
    /function deleteFlexibleTask\(id: string\)[\s\S]*task\.source\.kind !== "manual"[\s\S]*replan\(nextTasks, fixedEvents\);/,
  );
});
