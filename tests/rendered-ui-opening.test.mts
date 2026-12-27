import assert from "node:assert/strict";
import test from "node:test";
import type { Page, Route } from "playwright";
import { openApp, waitUntilLoaded, type OpenApp } from "./helpers/browser-app.ts";
import { GOOGLE_SETTINGS } from "./helpers/google.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek } from "./helpers/saved-week.ts";

// The page asks the server whose account is open and who gets what a student
// sends to an AI. These tests hold that answer back from the built app in
// Chromium, so run `pnpm build` first.

const OPENING = "**/api/opening";
const SETTINGS = { ...GOOGLE_SETTINGS, ANTHROPIC_API_KEY: "sk-ant-test" };

/** Runs a test on an app whose server has all its settings, and checks that the page made no error. */
async function withApp(options: Parameters<typeof openApp>[0], run: (app: OpenApp) => Promise<void>) {
  const restoreEnvironment = withEnvironment(SETTINGS);
  const app = await openApp(options);
  try {
    await run(app);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    restoreEnvironment();
  }
}

/** Holds back every answer to `url` until `release`. */
async function hold(page: Page, url: string) {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(url, async (route) => {
    await held;
    await route.fallback();
  });
  return { release };
}

const screen = (page: Page) => ({
  aiCard: page.getByRole("region", { name: /^AI is o/ }),
  link: page.locator("header a.account-link"),
  planner: page.getByTestId("weekly-planner"),
  planWithAi: page.getByRole("button", { name: "Plan with AI", exact: true }),
  readSyllabus: page.getByRole("button", { name: "Read a syllabus" }),
  rhythm: page.getByLabel("Preferred work rhythm"),
});

test("the page's script takes over the screen that came with the page, and does not draw it again", async () => {
  await withApp({}, async ({ page }) => {
    // The page has been read before its script runs, so this finds what the build has drawn.
    await page.addInitScript(() => {
      new MutationObserver((_changes, observer) => {
        const header = document.querySelector("header");
        if (!header) return;
        Reflect.set(window, "headerOfTheFile", header);
        observer.disconnect();
      }).observe(document, { childList: true, subtree: true });
    });
    await page.reload();
    await waitUntilLoaded(page);
    assert.equal(await page.evaluate(() => (Reflect.get(window, "headerOfTheFile") as Element).isConnected), true);
  });
});

test("both planners wait for the server's word on the account and the AI, and ask for it at once", async () => {
  await withApp({}, async (app) => {
    const { page } = app;
    const { link, planner } = screen(page);
    await app.idle();

    // Neither request waits for the answer to the other.
    for (const [held, other] of [["opening", "planner-state"], ["planner-state", "opening"]]) {
      const { release } = await hold(page, `**/api/${held}*`);
      const answered = page.waitForResponse(`**/api/${other}*`);
      await page.reload();
      await (await answered).finished();
      await page.getByText("Opening your week…").waitFor();
      await page.getByText("Loading saved data…").waitFor();
      assert.equal(await planner.count(), 0);
      release();
      await waitUntilLoaded(page);
      await page.unrouteAll();
      assert.equal(await link.textContent(), "Sign in");
      await planner.waitFor();
      await app.idle();
    }

    const { release } = await hold(page, OPENING);
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await waitUntilLoaded(page);
    await page.reload();
    await page.getByText("Loading saved draft…").waitFor();
    await app.idle();
    assert.equal(await page.getByTestId("course-planner").locator("button, input").count(), 0);
    release();
    await waitUntilLoaded(page);
    await page.getByRole("heading", { name: "Keep your planners in an account" }).waitFor();
    await page.getByRole("heading", { name: "AI is on" }).waitFor();
  });
});

test("without the server's word the week opens and is saved, and no AI gets anything that the student has not agreed to", async () => {
  await withApp({ agreedToAi: false }, async (app) => {
    const { page } = app;
    const { aiCard, link, planner, planWithAi, readSyllabus, rhythm } = screen(page);
    // The page's own wait of ten seconds passes in a fifth of one.
    await page.addInitScript(() => {
      const wait = window.setTimeout.bind(window);
      Reflect.set(window, "setTimeout", (run: () => void, ms: number) => wait(run, ms === 10_000 ? 200 : ms));
    });
    for (const [what, answer] of [
      ["an error", (route: Route) => route.fulfill({ status: 500, json: {} })],
      ["a page that is no answer", (route: Route) => route.fulfill({ body: "<html>Sign in to this Wi-Fi</html>" })],
      ["no connection", (route: Route) => route.abort()],
      ["silence", () => {}],
    ] as const) {
      await page.route(OPENING, answer);
      await page.reload();
      await waitUntilLoaded(page);
      await planner.waitFor();
      assert.deepEqual([await link.count(), await aiCard.count(), await readSyllabus.count()], [0, 0, 0], what);
      await page.getByText("LoadLens saves your week. With a copy in a file you can come back to it later.").waitFor();
      await page.unrouteAll();
    }

    await rhythm.selectOption("night-owl");
    assert.equal((await lastSavedWeek(app)).settings.workRhythm, "night-owl");
    await planWithAi.click();
    await page.getByText("LoadLens sent nothing to the AI, because it first has to show you what it sends. Reload the page, then try again.").waitFor();

    await page.reload();
    await waitUntilLoaded(page);
    await readSyllabus.waitFor();
    await aiCard.getByRole("heading", { name: "AI is off" }).waitFor();
    assert.equal(await link.textContent(), "Sign in");
  });
});

test("a page that cannot learn whose browser it is sends nothing to an AI under the agreement that the browser remembers", async () => {
  await withApp({ agreedToAi: false }, async (app) => {
    const { page } = app;
    const { aiCard, planner, planWithAi } = screen(page);
    await aiCard.getByRole("button", { name: "See what is sent" }).click();
    await page.getByRole("button", { name: "Turn on AI" }).click();
    await aiCard.getByRole("heading", { name: "AI is on" }).waitFor();

    await page.route(OPENING, (route) => route.abort());
    await page.reload();
    await waitUntilLoaded(page);
    await planner.waitFor();
    await planWithAi.click();
    await page.getByText("LoadLens sent nothing to the AI, because it first has to show you what it sends. Reload the page, then try again.").waitFor();

    // It was this student's own, so nothing of it is lost.
    await page.unrouteAll();
    await page.reload();
    await waitUntilLoaded(page);
    await aiCard.getByRole("heading", { name: "AI is on" }).waitFor();
  });
});
