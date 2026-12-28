import assert from "node:assert/strict";
import test from "node:test";
import type { Locator, Page } from "playwright";
import type { ImportedTaskDraft } from "../lib/loadlens/types.ts";
import { addDays } from "../lib/loadlens/zoned-time.ts";
import { eventually, focusedName, openApp } from "./helpers/browser-app.ts";
import { at, DECEMBER_WEEK, event, MONDAY, SUNDAY, WEDNESDAY } from "./helpers/december-week.ts";
import { claudeReply, holdBack, stubFetch, withEnvironment } from "./helpers/provider-harness.ts";
import { lastSavedWeek, openSavedWeek, savedWeek } from "./helpers/saved-week.ts";

// These tests click through the LoadLens Coach of the built app in Chromium,
// so run `pnpm build` first. The model is a stub: a request that asks to
// rename Groceries gets a change proposal, and any other request gets a long
// clarifying question that fills the transcript. (An answer would have to
// cite a validated fact.)

const RENAME = "Rename Groceries to Weekly groceries.";

// Just under the 1,000 characters a Coach message may have.
const longAnswer = Array.from(
  { length: 12 },
  (_, index) => `Point ${index + 1}: Thursday holds two classes and a lab, so keep that evening light.`,
).join(" ");

function stubCoach() {
  return stubFetch((call) =>
    claudeReply(
      JSON.stringify(call.body).includes(RENAME)
        ? {
            type: "change_proposal",
            message: "Rename the selected task.",
            citedFactIds: [],
            citedItemIds: [],
            operation: "update",
            itemKind: "flexible-task",
            targetId: "groceries",
            changes: [{ field: "title", value: "Weekly groceries" }],
          }
        : {
            type: "clarification",
            message: longAnswer,
            citedFactIds: [],
            citedItemIds: [],
            operation: "none",
            itemKind: "none",
            targetId: "none",
            changes: [],
          },
    ),
  );
}

function coach(page: Page) {
  const drawer = page.getByRole("dialog", { name: "LoadLens Coach" });
  return {
    drawer,
    log: drawer.getByRole("log", { name: "LoadLens Coach messages" }),
    composer: drawer.getByRole("textbox", { name: "Message LoadLens Coach" }),
    actions: page.getByRole("group", { name: "Proposal actions" }),
    async open() {
      await page.getByTestId("weekly-planner").getByRole("button", { name: "Ask LoadLens", exact: true }).click();
      await this.composer.waitFor();
    },
    async send(message: string) {
      await this.composer.fill(message);
      await drawer.getByRole("button", { name: "Send message to LoadLens Coach" }).click();
    },
  };
}

/** True when a click at the middle of `locator` would land on it. */
function canBeClicked(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return hit !== null && element.contains(hit);
  });
}

function blocksOf(page: Page, title: string) {
  return page.getByRole("button", { name: new RegExp(`^${title}, .* task$`) });
}

test("a Coach proposal opens in view and its Apply, Edit and Cancel stay usable outside the transcript", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubCoach();
  const app = await openApp();
  try {
    const { page } = app;
    const panel = coach(page);
    await panel.open();

    // Long replies until the transcript scrolls, as it does in a real chat.
    for (let answers = 1; ; answers += 1) {
      await panel.send("How busy is my Thursday?");
      await panel.log.getByText(longAnswer).nth(answers - 1).waitFor();
      const scrolls = await panel.log.evaluate((element) => element.scrollHeight > element.clientHeight);
      if (scrolls) break;
      assert.ok(answers < 4, "the transcript should scroll after a few long replies");
    }

    await panel.send(RENAME);
    await panel.actions.waitFor();
    const card = panel.log.getByRole("article", { name: "Proposed change for Groceries" });

    // The proposal is scrolled into view: it starts at the top of the
    // transcript, below its scroll padding, or all of it shows when it is too
    // short to get there. Two frames let the scroll land.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const placement = await card.evaluate((element, log) => {
      const port = log.getBoundingClientRect();
      const top = port.top + log.clientTop + (Number.parseFloat(getComputedStyle(log).scrollPaddingTop) || 0);
      const bottom = port.top + log.clientTop + log.clientHeight;
      const box = element.getBoundingClientRect();
      return {
        startsAtTop: Math.abs(box.top - top) <= 2,
        fullyShown: box.top >= top - 1 && box.bottom <= bottom + 1,
        proposal: [box.top, box.bottom],
        transcript: [top, bottom],
      };
    }, await panel.log.elementHandle());
    assert.ok(placement.startsAtTop || placement.fullyShown, JSON.stringify(placement));

    // The decisions sit outside the scrolling transcript, so they stay
    // clickable wherever the student scrolls it.
    assert.equal(await panel.log.getByRole("group", { name: "Proposal actions" }).count(), 0);
    const buttons = ["Apply", "Edit", "Cancel"].map((name) => panel.actions.getByRole("button", { name, exact: true }));
    for (const button of buttons) assert.ok(await canBeClicked(button));
    await panel.log.evaluate((element) => element.scrollTo({ top: 0, behavior: "instant" }));
    for (const button of buttons) assert.ok(await canBeClicked(button), "after scrolling the transcript to the top");

    // Nothing changes until the student applies the proposal.
    assert.ok((await blocksOf(page, "Groceries").count()) > 0);
    assert.equal(await blocksOf(page, "Weekly groceries").count(), 0);
    await buttons[0].click();
    await panel.actions.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "LoadLens Coach messages");
    await blocksOf(page, "Weekly groceries").first().waitFor({ state: "attached" });
    assert.equal(await blocksOf(page, "Groceries").count(), 0);

    // The change can be undone until the week is planned again for any
    // other reason; after that, an undo would restore a stale week.
    const undo = panel.drawer.getByRole("button", { name: "↶ Undo last change" });
    await undo.waitFor();
    await panel.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await panel.drawer.waitFor({ state: "detached" });
    await page.getByLabel("Preferred work rhythm").selectOption("night-owl");
    await panel.open();
    assert.equal(await undo.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("Cancel and Edit set a Coach proposal aside without changing the week", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubCoach();
  const app = await openApp();
  try {
    const { page } = app;
    const panel = coach(page);
    await panel.open();

    await panel.send(RENAME);
    await panel.actions.getByRole("button", { name: "Cancel", exact: true }).click();
    await panel.actions.waitFor({ state: "detached" });
    await panel.log.getByText("Proposal canceled. No calendar change was made.").waitFor();
    assert.equal(await focusedName(page), "LoadLens Coach messages");

    // Edit hands the request back to the student to reword.
    await panel.send(RENAME);
    await panel.actions.getByRole("button", { name: "Edit", exact: true }).click();
    await panel.actions.waitFor({ state: "detached" });
    assert.equal(await panel.composer.inputValue(), RENAME);
    assert.ok(await panel.composer.evaluate((element) => element === document.activeElement));

    assert.equal(fetchStub.calls.length, 2);
    assert.ok((await blocksOf(page, "Groceries").count()) > 0);
    assert.equal(await blocksOf(page, "Weekly groceries").count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a Coach change adds an event or deletes a routine, and Undo leaves the week as it was", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const change = (rest: object) => ({
    type: "change_proposal",
    message: "Done as you asked.",
    citedFactIds: [],
    citedItemIds: [],
    itemKind: "fixed-event",
    ...rest,
  });
  const fetchStub = stubFetch((_call, index) => claudeReply(index === 0
    ? change({
        operation: "create",
        targetId: "none",
        changes: [
          { field: "title", value: "Gym" },
          { field: "startAt", value: "2026-09-16T07:00:00-05:00" },
          { field: "endAt", value: "2026-09-16T08:00:00-05:00" },
          { field: "category", value: "personal" },
          { field: "location", value: "off-campus" },
        ],
      })
    : change({ operation: "delete", targetId: "routine-dinner-2026-09-16", changes: [] })));
  const app = await openApp();
  try {
    const { page } = app;
    const panel = coach(page);
    const wednesday = page.getByTestId("weekly-planner").locator(".day-track").nth(2);
    const gym = wednesday.getByRole("button", { name: /^Gym, / });
    const dinner = wednesday.getByRole("button", { name: /^Dinner, / });
    const apply = panel.actions.getByRole("button", { name: "Apply", exact: true });
    const undo = panel.drawer.getByRole("button", { name: "↶ Undo last change" });
    const before = await lastSavedWeek(app);
    await panel.open();

    await panel.send("Add Gym on Wednesday from 7 AM to 8 AM, a personal event off campus.");
    await apply.click();
    await gym.waitFor({ state: "attached" });
    const added = (await lastSavedWeek(app)).coreFixedEvents;
    assert.deepEqual(added.slice(0, -1), before.coreFixedEvents);
    assert.equal(added.at(-1)?.title, "Gym");
    await undo.click();
    await gym.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "LoadLens Coach messages");
    assert.deepEqual((await lastSavedWeek(app)).coreFixedEvents, before.coreFixedEvents);

    await panel.send("Delete the dinner on Wednesday.");
    await apply.click();
    await dinner.waitFor({ state: "detached" });
    assert.deepEqual((await lastSavedWeek(app)).routineExceptions, { "routine-dinner-2026-09-16": null });
    await undo.click();
    await dinner.waitFor({ state: "attached" });
    // The dinner follows its template again, not a copy of it.
    assert.deepEqual((await lastSavedWeek(app)).routineExceptions, {});
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

const CLARIFYING = {
  type: "clarification",
  message: "Which day do you mean?",
  citedFactIds: [],
  citedItemIds: [],
  operation: "none",
  itemKind: "none",
  targetId: "none",
  changes: [],
};

/** The dates of the demo week show their year in every year but their own, which is 2026. */
const IN_ITS_YEAR = { now: at(MONDAY, "09:00") };

test("the Coach says how busy one day is, and what is due next, in lines that the drawer has room for", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    ...CLARIFYING,
    type: "answer",
    message: "Thursday is one of your lighter days.",
    citedFactIds: ["weekly.thursday", "weekly.next-deadline", "weekly.conflict-count"],
  }));
  const app = await openApp(IN_ITS_YEAR);
  try {
    const { page } = app;
    const panel = coach(page);
    await panel.open();
    await panel.send("How busy is my Thursday, and what is due first?");
    const rows = panel.log.getByLabel("Validated schedule facts").locator("> div");
    await rows.first().waitFor();
    assert.deepEqual(await rows.evaluateAll((all) => all.map((row) => [...row.children].map((part) => part.textContent))), [
      ["Thu, Sep 17", "6h 30m planned: 4h 30m of events and commutes, 2h of work. 6h 30m still free for work."],
      ["Next deadline", "Tue, Sep 15, 10:00 PM: Algorithms problem set"],
      ["Overlaps between events", "0"],
    ]);
    for (const width of [1_280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      const cramped = await rows.evaluateAll((all) => all.flatMap((row) => [...row.children]
        .filter((part) => part.scrollWidth > part.clientWidth + 1 || part.clientWidth < 20 && part.textContent !== "0")
        .map((part) => part.textContent)));
      assert.deepEqual(cramped, [], `at ${width} px`);
    }
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("asked when something takes place, the Coach shows each of its times on a line of its own", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    ...CLARIFYING,
    type: "answer",
    message: "You study on Tuesday evening and on Wednesday, and the exam is on Thursday morning.",
    citedFactIds: ["weekly.thursday-list"],
    citedItemIds: ["db-exam-study"],
  }));
  const app = await openApp(IN_ITS_YEAR);
  try {
    const { page } = app;
    const panel = coach(page);
    await panel.open();
    await panel.send("When do I study for the database exam, and what else is on that day?");
    const rows = panel.log.getByLabel("Validated schedule facts").locator("> div");
    await rows.first().waitFor();
    // What a reader sees: `innerText` has a line break only where the page shows one.
    const shown = await rows.evaluateAll((all) => all.map((row) =>
      [...row.children].flatMap((part) => (part as HTMLElement).innerText.split("\n"))));
    assert.deepEqual(shown, [
      [
        "What is on Thu, Sep 17",
        "9:00 AM to 9:30 AM: Commute to campus",
        "9:30 AM to 10:45 AM: Database Systems exam",
        "10:45 AM to 11:15 AM: Commute home",
        "12:30 PM to 1:00 PM: Commute to campus",
        "1:00 PM to 2:15 PM: Human–Computer Interaction",
        "2:15 PM to 2:45 PM: Commute home",
        "2:45 PM to 4:45 PM: Grade weekly lab submissions",
      ],
      [
        "Study for Database Systems exam",
        "Tue, Sep 15, 7:00 PM to 9:00 PM",
        "Wed, Sep 16, 4:30 PM to 6:30 PM",
        "Wed, Sep 16, 7:00 PM to 9:00 PM",
        "Due Thu, Sep 17, 9:30 AM",
      ],
    ]);
    for (const width of [1_280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      assert.equal(await rows.evaluateAll((all) => all.some((row) =>
        [...row.children].some((part) => part.scrollWidth > part.clientWidth + 1))), false, `at ${width} px`);
    }
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the Coach gives each week the planner's verdict, and knows the deadlines that wait for an estimate", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const sent: string[] = [];
  const fetchStub = stubFetch((call) => {
    sent.push(JSON.stringify(call.body));
    return claudeReply({
      ...CLARIFYING,
      type: "answer",
      message: "LoadLens can say so much for now.",
      citedFactIds: ["weekly.feasibility"],
      citedItemIds: [sent.at(-1)?.includes("Quiz") ? "quiz" : "survey"],
    });
  });
  const app = await openApp({ now: at(WEDNESDAY, "12:00") });
  try {
    const { page } = app;
    const panel = coach(page);
    const waiting = (id: string, title: string, deadlineAt: string) => ({
      id, title, deadlineAt, source: { kind: "calendar", label: "Calendar" }, confirmationState: "estimate-needed",
    } as const);
    await openSavedWeek(app, {
      ...savedWeek(DECEMBER_WEEK),
      drafts: [
        waiting("reading", "Reading log", at(MONDAY, "17:00")),
        waiting("survey", "Survey", at(addDays(MONDAY, 7), "12:00")),
        waiting("quiz", "Quiz", at(SUNDAY, "17:00")),
      ],
    });
    const verdict = page.locator(".status-panel strong").first();
    const ask = async () => {
      await panel.open();
      const answers = panel.log.getByLabel("Validated schedule facts");
      const before = await answers.count();
      await panel.send("Is my week doable?");
      await answers.nth(before).waitFor();
      const rows = await answers.nth(before).locator("> div").evaluateAll((all) => all.map((row) =>
        [...row.children].flatMap((part) => (part as HTMLElement).innerText.split("\n"))));
      await page.keyboard.press("Escape");
      await panel.drawer.waitFor({ state: "detached" });
      return rows;
    };

    assert.equal(await verdict.innerText(), "Feasible so far");
    assert.deepEqual(await ask(), [
      ["Weekly feasibility", "Feasible so far"],
      ["Quiz", "Waits for your estimate", "Due Sun, Dec 27, 5:00 PM"],
    ]);
    // What is over is no deadline any more.
    assert.ok(sent[0].includes("Survey") && !sent[0].includes("Reading log"));

    await page.getByRole("button", { name: "Next week" }).click();
    assert.equal(await verdict.innerText(), "Not known yet");
    assert.deepEqual(await ask(), [
      ["Weekly feasibility", "Not known yet"],
      ["Survey", "Waits for your estimate", "Due Mon, Dec 28, 12:00 PM"],
    ]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("an estimate that the student gives in the chat plans a deadline, Undo lets it wait again, and another one replaces it", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const sent: string[] = [];
  const estimate = { itemKind: "waiting-deadline", minutes: 180 };
  const fetchStub = stubFetch((call) => {
    sent.push(JSON.stringify(call.body));
    return claudeReply({
      ...CLARIFYING,
      type: "change_proposal",
      message: "I can plan it with that estimate.",
      operation: "update",
      itemKind: estimate.itemKind,
      targetId: "report",
      changes: [{ field: "estimatedMinutes", value: estimate.minutes }],
    });
  });
  const app = await openApp({ now: at(WEDNESDAY, "12:00") });
  try {
    const { page } = app;
    const panel = coach(page);
    const report: ImportedTaskDraft = {
      id: "report",
      title: "Lab report",
      deadlineAt: at(SUNDAY, "17:00"),
      source: { kind: "calendar", label: "Calendar", externalId: "event-assignment-9", externalTime: at(SUNDAY, "17:00") },
      confirmationState: "estimate-needed",
    };
    await openSavedWeek(app, { ...savedWeek(DECEMBER_WEEK), drafts: [report] });
    const verdict = page.locator(".status-panel strong").first();
    const waitingCard = page.getByRole("article", { name: "Lab report", exact: true });
    const blocks = blocksOf(page, "Lab report");
    assert.deepEqual([await verdict.innerText(), await waitingCard.count(), await blocks.count()], ["Feasible so far", 1, 0]);

    await panel.open();
    await panel.send("The lab report takes me three hours.");
    await panel.actions.waitFor();
    const sides = panel.log.getByRole("article", { name: "Proposed change for Lab report" }).locator(".coach-field-list");
    const shown = async (side: Locator) => (await side.locator("> span").allTextContents()).join(", ");
    assert.equal(await shown(sides.first()), "StatusWaits for your estimate");
    assert.match(await shown(sides.last()), /^NameLab report, .*Duration3h, PriorityMust do, /u);
    // The name stands for the deadline, so the student can go on with "it".
    const discussed = JSON.stringify({ kind: "waiting-deadline", id: "report" });
    assert.ok(sent[0].includes(JSON.stringify(discussed).slice(1, -1)));

    await panel.actions.getByRole("button", { name: "Apply", exact: true }).click();
    await panel.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await blocks.first().waitFor();
    assert.deepEqual([await verdict.innerText(), await waitingCard.count()], ["Feasible", 0]);
    const planned = await lastSavedWeek(app);
    const task = planned.tasks.find(({ id }) => id === "report");
    assert.deepEqual([task?.estimatedMinutes, task?.source, planned.drafts], [180, report.source, []]);

    await panel.open();
    await panel.drawer.getByRole("button", { name: "↶ Undo last change" }).click();
    await panel.log.getByText("The last Coach change was undone").waitFor();
    // The Coach still speaks of the deadline when it opens again.
    await panel.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await panel.open();
    await panel.drawer.getByText("Discussing: Lab report").waitFor();
    await panel.send("It takes me 3 hours after all.");
    await panel.actions.waitFor();
    assert.ok(sent[1].includes(JSON.stringify(discussed).slice(1, -1)));
    await panel.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    assert.deepEqual([await verdict.innerText(), await waitingCard.count(), await blocks.count()], ["Feasible so far", 1, 0]);
    assert.deepEqual((await lastSavedWeek(app)).drafts, [report]);

    await panel.open();
    await panel.actions.getByRole("button", { name: "Apply", exact: true }).click();
    Object.assign(estimate, { itemKind: "flexible-task", minutes: 120 });
    await panel.send("Make it two hours.");
    await panel.actions.waitFor();
    await panel.actions.getByRole("button", { name: "Apply", exact: true }).click();
    await panel.actions.waitFor({ state: "detached" });
    const corrected = await lastSavedWeek(app);
    assert.deepEqual(corrected.tasks.filter(({ id }) => id === "report"), [{ ...task, estimatedMinutes: 120 }]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the card of a change names what changes in the planner's words, and what that does to the week", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply({
    ...CLARIFYING,
    type: "change_proposal",
    message: "I can give Groceries more time and an earlier deadline.",
    operation: "update",
    itemKind: "flexible-task",
    targetId: "groceries",
    changes: [
      { field: "deadlineAt", value: "2026-09-19T14:00:00-05:00" },
      { field: "estimatedMinutes", value: 150 },
      { field: "priority", value: "must" },
    ],
  }));
  const app = await openApp(IN_ITS_YEAR);
  try {
    const { page } = app;
    const panel = coach(page);
    await panel.open();
    await panel.send("Make Groceries a must-do of 2.5 hours, due Saturday at 2 PM.");
    await panel.actions.waitFor();
    const card = panel.log.getByRole("article", { name: "Proposed change for Groceries" });
    const pairs = (list: string) => card.locator(list).evaluateAll((lists) => lists.map((fields) =>
      [...fields.children].map((field) => {
        const [name, ...value] = [...field.childNodes].map((node) => node.textContent);
        return `${name}: ${value.join("")}`;
      })));
    assert.deepEqual(await pairs(".coach-field-list"), [
      ["Deadline: Sat, Sep 19, 6:00 PM", "Duration: 1h 30m", "Priority: Should do"],
      ["Deadline: Sat, Sep 19, 2:00 PM", "Duration: 2h 30m", "Priority: Must do", "Everything else: Stays as it is"],
    ]);
    assert.deepEqual(await pairs(".coach-impact-list"), [
      [
        "Weekly feasibility: Feasible so far, as before",
        "Flexible work placed: 18h 30m → 19h 30m",
        "Workload balance gap: 2h 30m → 3h 30m",
        "Most flexible work on one day: 4h → 4h 30m",
      ],
    ]);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("while the Coach works, the student sees for how long, writes on, and can take the question back", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const first = holdBack();
  const fetchStub = stubFetch(async (_call, index) => {
    if (index === 0) await first.held;
    return claudeReply(CLARIFYING);
  });
  const app = await openApp({ now: at(MONDAY, "09:00"), start: "new" });
  try {
    const { page } = app;
    const panel = coach(page);
    const waiting = panel.log.locator(".coach-waiting");
    const send = panel.drawer.getByRole("button", { name: "Send message to LoadLens Coach" });
    const isFocused = (locator: Locator) => locator.evaluate((element) => element === document.activeElement);
    const saved = JSON.stringify(await lastSavedWeek(app).catch(() => null));
    await panel.open();

    // Sent with the button, which keeps the focus although it is off now.
    await panel.send("How busy am I?");
    await waiting.getByText("Working on your question…").waitFor();
    await waiting.getByText("0 s", { exact: true }).waitFor();
    assert.ok(await isFocused(send));
    assert.equal(await send.getAttribute("aria-disabled"), "true");
    await app.setTime("2026-12-21T15:00:09Z");
    await waiting.getByText("9 s", { exact: true }).waitFor();
    await waiting.getByText("Working on your question…").waitFor();
    await app.setTime("2026-12-21T15:00:12Z");
    await waiting.getByText("Still working. An answer takes 35 seconds at most.").waitFor();
    await waiting.getByText("12 s", { exact: true }).waitFor();

    // The next question can be written, and is not sent before this one has its answer.
    await panel.composer.fill("And on Friday?");
    await panel.composer.press("Enter");
    assert.equal(await panel.composer.inputValue(), "And on Friday?");
    await panel.drawer.getByText("You can send your next message once this answer is here.").waitFor();

    // Closing the drawer does not take the question back.
    await page.keyboard.press("Escape");
    await panel.drawer.waitFor({ state: "detached" });
    await panel.open();
    await waiting.getByText("12 s", { exact: true }).waitFor();
    assert.equal(fetchStub.calls.length, 1);
    assert.equal(fetchStub.calls[0].signal?.aborted, false);

    // Stop does, and ends the model's work on it.
    await waiting.getByRole("button", { name: "Stop" }).click();
    await waiting.waitFor({ state: "detached" });
    await panel.log.getByText("You stopped this question. Nothing in your calendar has changed.").waitFor();
    assert.ok(await isFocused(panel.composer));
    assert.equal(await panel.composer.inputValue(), "And on Friday?");
    await eventually(() => fetchStub.calls[0].signal?.aborted, "the model still works on a question that was taken back");
    first.release();
    await app.idle();
    assert.equal(await panel.log.getByText(CLARIFYING.message).count(), 0);

    // It can be asked again, which leaves what the student has written.
    await panel.log.getByRole("button", { name: "Retry" }).click();
    await panel.log.getByText(CLARIFYING.message).waitFor();
    assert.equal(await panel.log.getByText("How busy am I?").count(), 1);
    assert.equal(await panel.composer.inputValue(), "And on Friday?");
    assert.ok(await isFocused(panel.log));
    await panel.composer.press("Enter");
    await panel.log.getByText(CLARIFYING.message).nth(1).waitFor();
    assert.equal(fetchStub.calls.length, 3);
    assert.equal(await panel.composer.inputValue(), "");
    assert.equal(JSON.stringify(await lastSavedWeek(app).catch(() => null)), saved);
    assert.deepEqual(app.errors, []);
  } finally {
    first.release();
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("the Tab key stays in the Coach's drawer, which Escape closes", async () => {
  const app = await openApp({ now: at(MONDAY, "09:00"), start: "new" });
  try {
    const { page } = app;
    const panel = coach(page);
    await panel.open();
    await page.waitForFunction(() => document.activeElement?.tagName === "TEXTAREA");
    for (const [key, name] of [
      ["Tab", "Send message to LoadLens Coach"],
      ["Tab", "New conversation"],
      ["Tab", "Close LoadLens Coach"],
      ["Shift+Tab", "New conversation"],
      ["Shift+Tab", "Send message to LoadLens Coach"],
    ]) {
      await page.keyboard.press(key);
      assert.equal(await focusedName(page), name);
    }
    await page.keyboard.press("Escape");
    await panel.drawer.waitFor({ state: "detached" });
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Enter that ends a word of an input method sends nothing, and Retry shows only where asking again can help", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const fetchStub = stubFetch(() => claudeReply(CLARIFYING, { stop_reason: "max_tokens" }));
  const app = await openApp({ now: at(MONDAY, "09:00"), start: "new" });
  try {
    const { page } = app;
    const panel = coach(page);
    const retry = panel.log.getByRole("button", { name: "Retry" });
    await panel.open();
    await panel.composer.fill("我这周忙吗");
    for (const composing of [{ isComposing: true }, { keyCode: 229 }]) {
      await panel.composer.dispatchEvent("keydown", { key: "Enter", ...composing });
    }
    assert.equal(await panel.composer.inputValue(), "我这周忙吗");
    assert.equal(await panel.log.getByRole("article").count(), 0);

    // The same question would get an answer of the same length.
    await panel.composer.press("Enter");
    await panel.log.getByText("was cut off").waitFor();
    assert.equal(await panel.log.locator(".coach-message.student").count(), 1);
    assert.equal(await retry.count(), 0);

    // A connection can come back.
    await page.route("**/api/claude/coach", (route) => route.abort());
    await panel.send("How busy am I?");
    await panel.log.getByText("could not reach the AI service").waitFor();
    assert.equal(await retry.isVisible(), true);

    // It is back, and the next question gets its answer, so Retry would ask that one again.
    await page.unroute("**/api/claude/coach");
    await panel.send("How busy is Friday?");
    await panel.log.getByText("was cut off").nth(1).waitFor();
    assert.equal(await retry.count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a new conversation drops the question that the Coach still works on, also from the other planner", async () => {
  const restoreEnvironment = withEnvironment({ ANTHROPIC_API_KEY: "sk-ant-test" });
  const first = holdBack();
  const fetchStub = stubFetch(async () => {
    await first.held;
    return claudeReply(CLARIFYING);
  });
  const app = await openApp({ now: at(MONDAY, "09:00"), start: "new" });
  try {
    const { page } = app;
    const panel = coach(page);
    const waiting = panel.log.locator(".coach-waiting");
    const openCourseCoach = async () => {
      await page.getByRole("button", { name: "Course planner" }).click();
      await page.locator(".coach-open-button").click();
      await panel.composer.waitFor();
    };
    await openCourseCoach();
    await panel.send("How busy is this draft?");
    await waiting.waitFor();

    // The question goes on while the student looks at the other planner.
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Weekly planner" }).click();
    await page.getByTestId("weekly-planner").waitFor();
    await openCourseCoach();
    await waiting.waitFor();
    await panel.drawer.getByRole("button", { name: "New conversation" }).click();
    await waiting.waitFor({ state: "detached" });
    await eventually(() => fetchStub.calls[0].signal?.aborted, "the model still works on a question of an old conversation");
    first.release();
    await app.idle();
    await panel.log.getByText("Make one planning question simpler.").waitFor();
    assert.equal(await panel.log.getByRole("article").count(), 0);
    assert.deepEqual(app.errors, []);
  } finally {
    first.release();
    await app.close();
    fetchStub.restore();
    restoreEnvironment();
  }
});

test("a week with more items than the Coach reads still opens, and the Coach says why it cannot help", async () => {
  const app = await openApp({ now: at(MONDAY, "07:00"), start: "new" });
  try {
    const slot = (index: number) => {
      const minute = 6 * 60 + Math.floor(index / 7) * 20;
      const time = (value: number) =>
        [Math.floor(value / 60), value % 60].map((part) => String(part).padStart(2, "0")).join(":");
      const date = DECEMBER_WEEK.dates[index % 7];
      return event(`Reminder ${index}`, at(date, time(minute)), at(date, time(minute + 15)));
    };
    await openSavedWeek(app, savedWeek(DECEMBER_WEEK, {
      extraEvents: Array.from({ length: 260 }, (_, index) => slot(index)),
      tasks: [],
    }));
    const view = coach(app.page);
    await view.open();
    await view.send("What is my busiest day?");
    await view.drawer.getByText(/more than the 250 events, tasks and planned blocks/).waitFor();
    assert.deepEqual(app.requests.filter((request) => request.path.startsWith("/api/claude/")), []);
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});

test("Ask LoadLens about this closes an item's editor and opens the Coach on that item", async () => {
  const app = await openApp();
  try {
    const { page } = app;
    const panel = coach(page);
    await page.getByRole("button", { name: /^Groceries, .* task$/ }).first().click();
    const editor = page.getByRole("dialog").filter({
      has: page.getByRole("button", { name: "Save task and replan" }),
    });
    await editor.getByRole("button", { name: "Ask LoadLens about this" }).click();
    await editor.waitFor({ state: "detached" });
    await panel.composer.waitFor();
    const target = panel.drawer.getByLabel("Discussing Groceries", { exact: true });
    await target.waitFor();
    await panel.drawer.getByRole("button", { name: "Stop discussing Groceries" }).click();
    await target.waitFor({ state: "detached" });
    assert.equal(await focusedName(page), "LoadLens Coach messages");

    // The editor that opened the Coach is gone, so closing the Coach puts
    // focus on the planner's own Coach button.
    await panel.drawer.getByRole("button", { name: "Close LoadLens Coach" }).click();
    await panel.drawer.waitFor({ state: "detached" });
    await page.waitForFunction(() => document.activeElement?.classList.contains("coach-open-button"));
    assert.deepEqual(app.errors, []);
  } finally {
    await app.close();
  }
});
