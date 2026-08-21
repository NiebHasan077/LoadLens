import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("keeps the student's planning-method choice after a fallback", async () => {
  const component = await readFile(
    new URL("../app/LoadLensApp.tsx", import.meta.url),
    "utf8",
  );
  const planningMethodWrites = [...component.matchAll(/setPlanningMethod\(([^)]*)\)/g)]
    .map((match) => match[1].trim());

  assert.deepEqual(planningMethodWrites, ["\"claude\"", "method"]);
  assert.match(
    component,
    /AI \+ validation remains selected so you can retry when ready\./,
  );
});
