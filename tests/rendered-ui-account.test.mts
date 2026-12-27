import assert from "node:assert/strict";
import test from "node:test";
import { eventually, openApp, waitUntilLoaded } from "./helpers/browser-app.ts";
import { at, MONDAY } from "./helpers/december-week.ts";
import { createFakeD1, quietServerWarnings, withFailingPlanReads } from "./helpers/fake-d1.ts";
import { createGoogle, GOOGLE_SETTINGS, SAM, showGoogleTo, ZOE, type Student } from "./helpers/google.ts";
import { setFetchResponder } from "./helpers/network-guard.ts";
import { withEnvironment } from "./helpers/provider-harness.ts";
import { storedWeek } from "./helpers/saved-week.ts";

// These tests sign in to an account in the built app in Chromium, so run
// `pnpm build` first. A stand-in answers for Google.

const LEE = { sub: "300000000000000000003", email: "lee.with.a.rather.long.name@students.university.example" };

type Settings = Parameters<typeof withEnvironment>[0];

/** Opens LoadLens in browsers of their own, which share one server and one Google. */
async function withBrowsers(
  run: (open: (options?: Parameters<typeof openApp>[0]) => ReturnType<typeof openBrowser>) => Promise<void>,
  { google = createGoogle(), settings = GOOGLE_SETTINGS }: { google?: ReturnType<typeof createGoogle>; settings?: Settings } = {},
) {
  const restoreEnvironment = withEnvironment(settings);
  setFetchResponder(google.answer);
  const database = createFakeD1();
  const opened: Array<Awaited<ReturnType<typeof openBrowser>>> = [];
  try {
    await run(async (options) => {
      const browser = await openBrowser({ database, ...options }, google);
      opened.push(browser);
      return browser;
    });
    assert.deepEqual(opened.flatMap(({ app }) => app.errors), []);
  } finally {
    for (const { app } of opened) await app.close();
    setFetchResponder(null);
    restoreEnvironment();
  }
}

async function openBrowser(options: Parameters<typeof openApp>[0], google: ReturnType<typeof createGoogle>) {
  const app = await openApp(options);
  const { page } = app;
  await showGoogleTo(page, google, [ZOE, SAM, LEE]);
  /** The questions that the page has asked, and what the student answers. */
  const asked: string[] = [];
  const student = { agrees: true };
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void (student.agrees ? dialog.accept() : dialog.dismiss());
  });
  const link = page.locator("header a.account-link");
  const card = page.getByRole("region", { name: /^(Keep your planners in an account|Signed in as )/ });
  const loaded = async () => {
    await waitUntilLoaded(page);
    await app.idle();
  };
  /** Presses a button that leads away from the page, and waits until it is back. */
  const andBack = async (press: () => Promise<void>) => {
    await app.idle();
    await Promise.all([page.waitForEvent("load"), press()]);
    await loaded();
  };
  return {
    andBack,
    app,
    asked,
    card,
    link,
    loaded,
    page,
    async reload() {
      await page.reload();
      await loaded();
    },
    rhythm: page.getByLabel("Preferred work rhythm"),
    async signIn({ email }: Student = ZOE, from = card) {
      await from.getByRole("button", { name: "Sign in with Google" }).click();
      await page.getByRole("link", { name: `Continue as ${email}` }).click();
      await page.waitForURL((url) => url.pathname === "/");
      await loaded();
    },
    student,
    twoPlans: (plan: string) => page.getByRole("region", { name: `This browser has a ${plan} that is not in your account` }),
  };
}

test("a student who signs in finds the week in another browser, and signing out leaves nothing there", async () => {
  await withBrowsers(async (open) => {
    const laptop = await open();
    await laptop.rhythm.selectOption("early-bird");
    assert.equal(await laptop.link.textContent(), "Sign in");
    await laptop.link.click();
    await laptop.signIn();
    assert.equal(new URL(laptop.page.url()).search, "", "a reload is not another sign-in");
    assert.equal(await laptop.link.textContent(), ZOE.email);
    assert.equal(await laptop.rhythm.inputValue(), "early-bird");
    await laptop.card.getByRole("heading", { name: `Signed in as ${ZOE.email}` }).waitFor();
    await laptop.page.getByText("LoadLens saves your week in your account.").waitFor();

    // The other browser begins with an empty week, whose guide knows the way.
    const phone = await open({ start: "new" });
    const guide = phone.page.getByRole("region", { name: "Set up your week in four steps" });
    const flexible = guide.getByRole("radio", { name: /^Flexible/ });
    await flexible.check();
    await guide.getByRole("link", { name: "Sign in" }).click();
    await phone.page.waitForFunction(() => {
      const { top } = document.querySelector("#account-title")!.getBoundingClientRect();
      return top > 112 && top < innerHeight;
    });
    await phone.signIn();
    assert.equal(await phone.rhythm.inputValue(), "early-bird");
    assert.equal(await guide.count(), 0, "the week of the account is set up");
    assert.equal(await phone.twoPlans("week").count(), 0);

    await phone.rhythm.selectOption("night-owl");
    await phone.app.idle();
    await laptop.reload();
    assert.equal(await laptop.rhythm.inputValue(), "night-owl");
    // The planner has looked into this student's Canvas calendar today.
    await phone.page.evaluate(() => localStorage.setItem("loadlens-canvas-looked", "today"));

    await phone.andBack(() => phone.card.getByRole("button", { name: "Sign out", exact: true }).click());
    assert.equal(await phone.link.textContent(), "Sign in");
    assert.equal(await flexible.isChecked(), false, "whoever comes next has chosen nothing");
    const left = JSON.stringify([
      await phone.page.evaluate(() => ({ ...localStorage, ...sessionStorage })),
      (await phone.page.context().cookies()).map(({ name }) => name),
      await phone.page.content(),
    ]);
    assert.doesNotMatch(left, /school\.example|loadlens_sign_in|loadlens_to_google|loadlens-canvas-looked/);
    await laptop.reload();
    assert.equal(await laptop.link.textContent(), ZOE.email, "only this browser was signed out");
    assert.deepEqual(phone.asked, []);
  });
});

test("a browser with a plan of its own keeps it until the student has decided", async () => {
  await withBrowsers(async (open) => {
    const openCourses = async ({ app, page }: Awaited<ReturnType<typeof openBrowser>>, course: string) => {
      await page.getByRole("button", { name: "Course planner", exact: true }).click();
      await page.getByText("Draft saved").waitFor();
      await page.locator("label.course-option").filter({ hasText: course }).click();
      await app.idle();
    };
    const laptop = await open();
    await openCourses(laptop, "CS 2500");
    await laptop.signIn();

    const phone = await open();
    await phone.rhythm.selectOption("night-owl");
    await openCourses(phone, "CS 2500");
    await openCourses(phone, "CS 2500");
    await phone.signIn();
    const dataStructures = phone.page.getByTestId("course-toggle-cs-2500-a");
    assert.equal(await dataStructures.isChecked(), false, "the draft of the account");
    const draft = phone.twoPlans("course draft");
    await draft.getByText(/^Below is the course draft of your account\. .* last on \w+ \d+, \d{4} at \d+:\d\d [AP]M\. /).waitFor();
    await phone.andBack(() => draft.getByRole("button", { name: "Delete it" }).click());
    assert.equal(await draft.count(), 0);
    assert.equal(await dataStructures.isChecked(), false);

    await phone.page.getByRole("button", { name: "Weekly planner", exact: true }).click();
    const week = phone.twoPlans("week");
    assert.equal(await phone.rhythm.inputValue(), "flexible", "the week of the account");
    phone.student.agrees = false;
    const useIt = week.getByRole("button", { name: "Use the week of this browser" });
    await useIt.click();
    await phone.app.idle();
    assert.equal(await phone.rhythm.inputValue(), "flexible");
    phone.student.agrees = true;
    await phone.andBack(() => useIt.click());
    assert.equal(await phone.rhythm.inputValue(), "night-owl");
    assert.equal(await week.count(), 0);
    assert.deepEqual(phone.asked, [
      "Delete the course draft that this browser kept? This cannot be undone.",
      ...Array(2).fill("Replace the week in your account with the one that this browser kept? To go back later, cancel and save a copy of the week below first."),
    ]);
  });
});

test("a browser's own week is offered in place of the account's only while that one is on screen", async () => {
  const database = withFailingPlanReads();
  const restoreWarnings = quietServerWarnings();
  try {
    await withBrowsers(async (open) => {
      const laptop = await open({ database });
      await laptop.rhythm.selectOption("early-bird");
      await laptop.signIn();
      const phone = await open({ database });
      await phone.rhythm.selectOption("night-owl");
      await phone.signIn();
      const offer = phone.twoPlans("week");
      await offer.waitFor();

      // The account's week does not load, so what is on screen instead is not "the week of your account".
      database.failing.add("weekly");
      await phone.page.reload();
      await phone.page.getByText("Saved week did not load.").waitFor();
      assert.equal(await offer.count(), 0);
      database.failing.clear();
      await phone.reload();
      await offer.waitFor();

      // Another browser has changed it since.
      await laptop.rhythm.selectOption("flexible");
      await laptop.app.idle();
      await phone.rhythm.selectOption("night-owl");
      await phone.page.getByRole("alert").filter({ hasText: "Changes here are not saved." }).waitFor();
      assert.equal(await offer.count(), 0);
      await phone.andBack(() => phone.page.getByRole("button", { name: "Load the newer week" }).click());
      await offer.waitFor();
    });
  } finally {
    restoreWarnings();
  }
});

test("who signs out while changes cannot be saved is asked first, and deleting the account asks once", async () => {
  await withBrowsers(async (open) => {
    const { andBack, app, asked, card, link, page, rhythm, signIn, student } = await open();
    await signIn();
    let isDown = true;
    await page.route("**/api/planner-state?*", (route) =>
      isDown && route.request().method() === "PUT" ? route.fulfill({ status: 500, json: {} }) : route.continue());
    const signOut = card.getByRole("button", { name: "Sign out", exact: true });
    const lost = (plan: string) =>
      `LoadLens could not save your last changes to your ${plan}. They are lost when you go on. To keep them, cancel and save a copy of your ${plan} first.`;

    // The question names the planner, also when it is not the one on screen.
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await page.getByText("Draft saved").waitFor();
    await page.locator("label.course-option").filter({ hasText: "CS 2500" }).click();
    await page.getByText("Storage unavailable").waitFor();
    assert.match(await card.innerText(), /LoadLens is not saving your changes here at the moment\. .* what it has saved is there too\./);
    await page.getByRole("button", { name: "Weekly planner", exact: true }).click();
    await waitUntilLoaded(page);
    student.agrees = false;
    await signOut.click();
    await eventually(() => asked.length > 0, "nothing asked before the change was lost");
    await app.idle();
    assert.deepEqual(asked.splice(0), [lost("course draft")]);
    assert.equal(await link.textContent(), ZOE.email);

    student.agrees = true;
    await rhythm.selectOption("night-owl");
    await andBack(() => signOut.click());
    assert.deepEqual(asked.splice(0), [lost("week and your course draft")]);
    assert.equal(await link.textContent(), "Sign in");

    // Once they can be saved there is nothing to ask.
    isDown = false;
    await signIn();
    isDown = true;
    await rhythm.selectOption("early-bird");
    await page.getByText("Storage unavailable").waitFor();
    isDown = false;
    await andBack(() => signOut.click());
    assert.deepEqual(asked, []);

    await signIn();
    assert.equal(await rhythm.inputValue(), "early-bird");
    isDown = true;
    await rhythm.selectOption("flexible");
    await andBack(() => card.getByRole("button", { name: "Delete account" }).click());
    assert.equal(asked.length, 1);
    assert.match(asked[0], /^Delete your account\?/);
  });
});

test("what a student changes just before signing out is in the account, and not in the browser", async () => {
  await withBrowsers(async (open) => {
    const { app, card, link, loaded, page, signIn } = await open({ start: "new" });
    // Nothing is stored in a new account, so no save of it replaces anything.
    await signIn();
    await app.idle();
    await page.getByRole("button", { name: "Load demo week" }).click();
    await Promise.all([
      page.waitForEvent("load"),
      card.getByRole("button", { name: "Sign out", exact: true }).click(),
    ]);
    await loaded();
    assert.equal(await link.textContent(), "Sign in");
    assert.equal((await storedWeek(app)).state, null);
    await signIn();
    assert.ok((await storedWeek(app)).state);
  });
});

test("the other tabs follow a sign-in and a sign-out, and AI is off for whoever comes next", async () => {
  await withBrowsers(async (open) => {
    const browser = await open({ agreedToAi: false });
    const { page } = browser;
    const ai = (state: string) => page.getByRole("heading", { name: `AI is ${state}` });
    await page.getByRole("button", { name: "See what is sent" }).click();
    await page.getByRole("button", { name: "Turn on AI" }).click();
    await ai("on").waitFor();

    const otherTab = await browser.app.openTab();
    const otherLink = otherTab.locator("header a.account-link");
    const otherRhythm = otherTab.getByLabel("Preferred work rhythm");
    assert.equal(await otherLink.textContent(), "Sign in");
    await browser.signIn();
    await otherLink.getByText(ZOE.email).waitFor();
    await waitUntilLoaded(otherTab);
    await ai("on").waitFor();
    // What a tab changes now goes to the account.
    await otherRhythm.selectOption("early-bird");
    await browser.app.idle();

    await browser.andBack(() => browser.card.getByRole("button", { name: "Sign out", exact: true }).click());
    await otherLink.getByText("Sign in").waitFor();
    await otherTab.getByRole("region", { name: "Set up your week in four steps" }).waitFor();
    await ai("off").waitFor();
    await browser.signIn(SAM);
    await otherLink.getByText(SAM.email).waitFor();
    await otherTab.getByRole("region", { name: "Set up your week in four steps" }).waitFor();
  }, { settings: { ...GOOGLE_SETTINGS, ANTHROPIC_API_KEY: "test-key" } });
});

test("signing out and deleting the account turn AI off in every tab, also when the next page cannot learn who uses it", async () => {
  await withBrowsers(async (open) => {
    for (const button of ["Sign out", "Sign out everywhere", "Delete account"]) {
      const { andBack, app, card, page, reload, signIn } = await open({ agreedToAi: false });
      await signIn();
      await page.getByRole("button", { name: "See what is sent" }).click();
      await page.getByRole("button", { name: "Turn on AI" }).click();
      const otherTab = await app.openTab();
      await otherTab.getByRole("heading", { name: "AI is on" }).waitFor();

      await page.route("**/api/opening", (route) => route.abort());
      await andBack(() => card.getByRole("button", { name: button, exact: true }).click());
      await otherTab.getByRole("heading", { name: "AI is off" }).waitFor();

      await page.unrouteAll();
      await reload();
      await page.getByRole("heading", { name: "AI is off" }).waitFor();
    }
  }, { settings: { ...GOOGLE_SETTINGS, ANTHROPIC_API_KEY: "test-key" } });
});

test("the guide of whoever comes next stays open until they close it, however late the page learns who that is", async () => {
  await withBrowsers(async (open) => {
    const { andBack, card, page, signIn } = await open({ now: at(MONDAY, "09:00"), start: "new" });
    const guide = page.getByRole("region", { name: "Set up your week in four steps" });
    const closeGuide = guide.getByRole("button", { name: "Close guide" });
    const addTask = async () => {
      await guide.getByRole("button", { name: "Add a task" }).click();
      const form = page.getByRole("dialog", { name: "Add task and replan" });
      await form.getByLabel("Task name").fill("Read chapter 4");
      await form.getByLabel("Duration (minutes)").fill("60");
      await form.getByRole("button", { name: "Confirm task and replan" }).click();
      await form.waitFor({ state: "detached" });
    };
    await signIn();
    await addTask();
    await closeGuide.click();

    // The empty week of the browser is there before the page knows that nobody is signed in.
    await page.route("**/api/opening", async (route) => {
      await page.waitForResponse("**/api/planner-state?*");
      await new Promise((resolve) => setTimeout(resolve, 300));
      await route.fallback();
    });
    await andBack(() => card.getByRole("button", { name: "Sign out", exact: true }).click());
    await addTask();
    await closeGuide.waitFor();
  });
});

test("a student can cancel at Google, and hears once when a sign-in fails", async () => {
  const answers: Parameters<typeof createGoogle>[0] = {};
  await withBrowsers(async (open) => {
    const { app, card, link, loaded, page, reload, rhythm, signIn } = await open();
    const failure = page.getByRole("alert").filter({ hasText: "LoadLens could not sign you in" });
    await rhythm.selectOption("early-bird");
    await app.idle();
    await card.getByRole("button", { name: "Sign in with Google" }).click();
    await page.getByRole("link", { name: "Cancel" }).click();
    await loaded();
    assert.equal(await failure.count(), 0);

    answers.response = () => new Response(null, { status: 503 });
    const warn = console.warn;
    console.warn = () => {};
    await signIn().finally(() => {
      console.warn = warn;
    });
    await failure.waitFor();
    assert.equal(await link.textContent(), "Sign in");
    assert.equal(await rhythm.inputValue(), "early-bird");
    assert.equal(new URL(page.url()).search, "");
    await reload();
    assert.equal(await failure.count(), 0, "it is no news any more");

    const openAt = async (address: string) => {
      await page.goto(new URL(address, page.url()).href);
      await loaded();
    };
    await openAt("/?failed=<b>nonsense");
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(new URL(page.url()).search, "");
    await openAt("/?failed=sign-in");
    delete answers.response;
    await signIn(ZOE, failure);
    assert.equal(await link.textContent(), ZOE.email);
    assert.equal(await failure.count(), 0);
  }, { google: createGoogle(answers) });
});

test("a student can sign out everywhere, and delete the account", async () => {
  await withBrowsers(async (open) => {
    const laptop = await open();
    await laptop.signIn();
    const phone = await open({ start: "new" });
    await phone.signIn();
    await phone.andBack(() => phone.card.getByRole("button", { name: "Sign out everywhere" }).click());
    assert.equal(await phone.link.textContent(), "Sign in");
    // The page that is still open there cannot save the account's week as its own.
    await laptop.rhythm.selectOption("early-bird");
    await laptop.page.getByRole("alert").filter({ hasText: "Changes here are not saved." }).waitFor();
    await laptop.reload();
    assert.equal(await laptop.link.textContent(), "Sign in");
    assert.equal(await laptop.rhythm.inputValue(), "flexible");

    await laptop.signIn();
    const sample = laptop.page.getByText("Sample data", { exact: true });
    await sample.waitFor();
    const deleteAccount = laptop.card.getByRole("button", { name: "Delete account" });
    laptop.student.agrees = false;
    await deleteAccount.click();
    await laptop.app.idle();
    assert.equal(await laptop.link.textContent(), ZOE.email);
    laptop.student.agrees = true;
    await laptop.andBack(() => deleteAccount.click());
    assert.equal(await laptop.link.textContent(), "Sign in");
    assert.equal(await sample.count(), 0);
    assert.match(laptop.asked[1], /^Delete your account\? Your week, your course draft and your Canvas link are deleted in every browser\. This cannot be undone\./);
    await phone.signIn();
    // The new account is empty, and its guide does not ask this student to sign in.
    const guide = phone.page.getByRole("region", { name: "Set up your week in four steps" });
    await guide.waitFor();
    assert.equal(await guide.getByRole("link", { name: "Sign in" }).count(), 0);
  });
});

test("without Google's settings nothing on the page speaks of accounts", async () => {
  await withBrowsers(async (open) => {
    const { link, page } = await open({ start: "new" });
    const texts = [await page.locator("main").innerText()];
    await page.getByRole("button", { name: "Course planner", exact: true }).click();
    await page.getByText("Draft saved").waitFor();
    texts.push(await page.locator("main").innerText());
    assert.match(texts[0], /LoadLens saves your week for this browser only\./);
    for (const text of texts) assert.doesNotMatch(text, /account|sign in|google/i);
    assert.equal(await link.count(), 0);
  }, { settings: {} });
});

test("the way to the account has its place in the top bar at any window width", async () => {
  await withBrowsers(async (open) => {
    const { page, signIn } = await open();
    const check = async (state: string) => {
      for (const view of ["Course planner", "Weekly planner"]) {
        await page.getByRole("button", { name: view, exact: true }).click();
        for (const width of [320, 390, 641, 768, 821, 1000, 1021, 1280, 1600]) {
          await page.setViewportSize({ width, height: 900 });
          const problems = await page.locator("header.topbar").evaluate((bar) => {
            const parts = [".brand", ".workspace-switcher", ".account-link", ".storage-status", ".reset-data-button", ".demo-badge"]
              .flatMap((part) => [...bar.querySelectorAll(part)].map((element) => ({ part, box: element.getBoundingClientRect() })))
              .filter(({ box }) => box.width > 0);
            const outside = parts.filter(({ box }) => box.left < 0 || box.right > innerWidth).map(({ part }) => `${part} outside`);
            const covered = parts.flatMap(({ part, box }, index) => parts.slice(index + 1)
              .filter(({ box: other }) => other.left < box.right && box.left < other.right && other.top < box.bottom && box.top < other.bottom)
              .map((other) => `${part} on ${other.part}`));
            const { height = 0, width = 0 } = parts.find(({ part }) => part === ".account-link")?.box ?? {};
            return [...outside, ...covered, ...(height < 24 || width < 24 ? ["link too small to touch"] : [])];
          });
          assert.deepEqual(problems, [], `${state}, ${view} at ${width} pixels`);
        }
      }
    };
    await check("signed out");
    await signIn(LEE);
    await check("signed in");
  });
});
