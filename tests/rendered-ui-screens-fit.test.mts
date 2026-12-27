import assert from "node:assert/strict";
import test from "node:test";
import { openApp } from "./helpers/browser-app.ts";

// These tests look at the screens of the built app in Chromium at the widths
// of a phone, a tablet and a laptop, so run `pnpm build` first.

const WIDTHS = [390, 700, 1_280];

test("no screen of either planner scrolls sideways, and the week grids hold what a finger can hit in their own box", async () => {
  const app = await openApp();
  const { page } = app;
  const tooWide: string[] = [];
  async function look(screen: string) {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const { grid, over, smallest } = await page.evaluate(() => {
        const week = document.querySelector(".calendar-scroll-window")!;
        const box = week.getBoundingClientRect();
        const items = [...week.querySelectorAll("[tabindex]")].map((item) => item.getBoundingClientRect());
        return {
          grid: { left: box.left, right: box.right },
          over: document.documentElement.scrollWidth - innerWidth,
          smallest: Math.min(...items.flatMap((item) => [item.width, item.height])),
        };
      });
      if (over > 0) tooWide.push(`${screen} at ${width}: ${over} px`);
      assert.ok(grid.left >= 0 && (over > 0 || grid.right <= width), `the grid of ${screen} at ${width}`);
      // WCAG 2.2 asks for 24 pixels each way.
      assert.ok(smallest >= 24, `an item of ${screen} at ${width} is only ${smallest} px`);
    }
  }
  try {
    await look("the weekly schedule");
    await page.getByRole("button", { name: "Workload heatmap" }).click();
    await look("the weekly heatmap");
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await page.getByTestId("course-planner").getByText("Draft saved").waitFor();
    await look("the course schedule");
    await page.getByTestId("course-heatmap-toggle").click();
    await look("the course heatmap");
    assert.deepEqual(tooWide, []);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

/** The contrast of a text with white, as WCAG 2 measures it. */
function contrastWithWhite(color: string) {
  const [red, green, blue] = color.match(/\d+/g)!.map((part) => {
    const share = Number(part) / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 1.05 / (0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05);
}

test("small text and the mark of the focus can be seen, and the draft schedule names no time zone", async () => {
  const app = await openApp();
  const { page } = app;
  async function readable(selector: string) {
    const color = await page.locator(selector).first().evaluate((element) => getComputedStyle(element).color);
    assert.ok(contrastWithWhite(color) >= 4.5, `${selector} is ${color}`);
  }
  try {
    await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => getComputedStyle(document.activeElement!).outlineColor);
    assert.ok(contrastWithWhite(outline) >= 3, `the outline is ${outline}`);
    await readable(".time-label");
    await page.getByRole("button", { name: "Workload heatmap" }).click();
    await readable(".heat-scale small");
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    const planner = page.getByTestId("course-planner");
    await planner.getByText("Draft saved").waitFor();
    await readable(".time-label");
    // Its days are weekdays of a semester, so its hours belong to no zone.
    assert.equal(await planner.locator(".corner-label").textContent(), "");
    await page.getByTestId("course-heatmap-toggle").click();
    await readable(".course-heatmap-insight span");
    assert.equal(await planner.locator(".corner-label").textContent(), "");
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("the sentence of the verdict has room beside a short label and under a long one", async () => {
  const app = await openApp();
  const { page } = app;
  try {
    await page.setViewportSize({ width: 1_280, height: 900 });
    const panel = page.locator(".status-panel");
    // The demo week has a deadline without an estimate, so its label is long.
    await panel.getByText("Feasible so far", { exact: true }).waitFor();
    const { height, sentence } = await panel.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      sentence: element.querySelector("p")!.getBoundingClientRect().width,
    }));
    assert.ok(sentence >= 220, `the sentence is ${sentence} px wide`);
    assert.ok(height <= 240, `the card is ${height} px high`);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
