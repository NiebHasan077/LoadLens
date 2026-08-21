import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("keeps proposal decisions visible outside the scrolling Coach transcript", async () => {
  const component = await readFile(new URL("../app/LoadLensCoach.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

  assert.match(component, /className="coach-decision-bar"/);
  assert.match(component, />Apply<\/button>/);
  assert.match(component, />Edit<\/button>/);
  assert.match(component, />Cancel<\/button>/);
  assert.match(component, /proposalRef\.current\?\.scrollIntoView\(\{ block: "start" \}\)/);
  assert.match(component, /ref=\{proposalRef\}/);
  assert.match(styles, /\.coach-decision-bar\s*\{[^}]*flex:\s*0 0 auto;/s);
  assert.match(styles, /\.coach-proposal-card\s*\{[^}]*flex:\s*0 0 auto;/s);
});
