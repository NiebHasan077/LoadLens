import assert from "node:assert/strict";
import test from "node:test";
import { weekRangeLabel } from "../lib/loadlens/calendar-display.ts";
import { clashesOf } from "../lib/loadlens/clashes.ts";
import { buildWeeklyCoachContext } from "../lib/loadlens/coach-context.ts";
import { selectWeeklyContextualPrompt } from "../lib/loadlens/contextual-prompts.ts";
import { defaultSelectedCourseIds, demoWeeklyCommitments } from "../lib/loadlens/course-planner.ts";
import { newWeekAfter, savedWithNext, weekAhead, weekIsOver, withWorkBack } from "../lib/loadlens/new-week.ts";
import type {
  CoursePlannerSnapshot,
  Handover,
  PlannedWeek,
  SaveBasis,
  WeeklyPlannerSnapshot,
} from "../lib/loadlens/persistence.ts";
import { LARGEST_PLANNER_FILE, plannerFile, readPlannerFile } from "../lib/loadlens/planner-file.ts";
import { weekOf } from "../lib/loadlens/planner-week.ts";
import { planAsOf, planAt } from "../lib/loadlens/replan.ts";
import { isRoutineEvent, missedMeals, withRoutines } from "../lib/loadlens/routines.ts";
import { currentWeek, demoWeek, schedulingInputOf, startingWeek } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, PlanWishes } from "../lib/loadlens/types.ts";
import { weekDates } from "../lib/loadlens/zoned-time.ts";
import { REQUEST_BODY_LIMITS } from "../lib/server/request-guards.ts";
import {
  at,
  DECEMBER_WEEK,
  event,
  MONDAY,
  onScreen,
  SATURDAY,
  SUNDAY,
  task,
  TUESDAY,
  WEDNESDAY,
} from "./helpers/december-week.ts";
import { generatedWeek } from "./helpers/generated-week.ts";
import { demoWeekMovedTo } from "./helpers/moved-week.ts";

const NOW = Date.parse(at(WEDNESDAY, "10:05"));
const NEXT_MONDAY = at("2026-12-28", "08:00");
const WISHES = "Keep Friday light.\nNo work after 8 PM, and the essay in the morning. Surprise me!";
const NOT_A_COPY = "This file is not a copy that LoadLens saved.";
const DAMAGED = "This copy is damaged, so nothing was loaded.";

const LAB: FixedEvent = {
  ...event("imported-1", at(TUESDAY, "13:00"), at(TUESDAY, "14:50")),
  title: "Organic Lab",
  category: "class",
  location: "online",
  source: {
    kind: "calendar",
    label: "Calendar",
    calendarId: "school-calendar",
    externalId: `lab@school/${TUESDAY}`,
    externalTime: `${at(TUESDAY, "13:00")}/${at(TUESDAY, "14:50")}`,
  },
};

/** A class that its calendar has called off for this week. */
const SEMINAR: FixedEvent = {
  ...event("seminar", at(WEDNESDAY, "13:00"), at(WEDNESDAY, "14:15")),
  title: "Law seminar",
  category: "class",
  location: "campus",
  source: {
    kind: "calendar",
    label: "Calendar",
    externalId: `seminar@school/${WEDNESDAY}`,
    externalTime: `${at(WEDNESDAY, "13:00")}/${at(WEDNESDAY, "14:15")}`,
    isCalledOff: true,
  },
};

/** The wishes that the AI read out of the student's words, one of each kind. */
function wishesFor(taskId: string): PlanWishes {
  return {
    inWords: WISHES,
    read: [
      { words: "Keep Friday light", kind: "light-day", dates: ["2026-12-25"] },
      { words: "Keep Friday light", kind: "free-day", dates: null },
      { words: "No work after 8 PM", kind: "not-after", dates: null, time: "20:00" },
      { words: "No work", kind: "not-before", dates: [MONDAY, SUNDAY], time: "08:30" },
      { words: "the essay in the morning", kind: "task-time", taskId, partOfDay: "morning" },
      { words: "Surprise me", kind: "other" },
    ],
  };
}

/** A week with one of everything that a planner saves, planned by the AI and changed on Wednesday. */
function fullWeek(): WeeklyPlannerSnapshot {
  const { drafts, settings, tasks, ...moved } = demoWeekMovedTo(DECEMBER_WEEK);
  const coreFixedEvents = [...moved.coreFixedEvents, LAB];
  const [changed, deleted] = withRoutines(coreFixedEvents, {}, DECEMBER_WEEK).filter(isRoutineEvent);
  const routineExceptions = { [changed.id]: { ...changed, title: "Bus to campus" }, [deleted.id]: null };
  // No day has room for this one, so the plan names it as not scheduled.
  const thesis = task("Thesis", 1_440, { splitting: { allowed: false } });
  const grant = task("Grant", 90, {
    earliestStartAt: NEXT_MONDAY,
    deadlineAt: at("2027-01-08", "17:00"),
    source: { kind: "syllabus", label: "Syllabus" },
  });
  const week = startingWeek(
    { cancelled: [SEMINAR], coreFixedEvents, drafts, routineExceptions, settings, tasks: [...tasks, thesis, grant] },
    Date.parse(settings.horizonStartAt),
  );
  return {
    ...week,
    plan: { ...planAt(schedulingInputOf(week), week.plan, NOW), wishes: wishesFor(tasks[0].id) },
    acceptedPlan: { ...week.plan, status: "accepted" },
    planSource: "claude",
    localPlan: week.plan,
    wishes: WISHES,
    calendarDecisions: [`${LAB.source.externalTime} lab@school`, `${at(SATURDAY, "12:00")} survey`],
    handover: {
      endedWeek: { ...DECEMBER_WEEK, dates: weekDates("2026-12-07") },
      isPlanned: false,
      repeated: ["Data Structures", "TA office hours"],
      stillToDo: ["Grant"],
      done: ["Reading"],
      // The grant goes on this week.
      doneWork: [task("Reading", 45, { splitting: { allowed: false } }), { ...grant, estimatedMinutes: 60 }],
      tooLate: ["Poster"],
      oneOff: ["Dentist"],
    },
  };
}

/** The same week once the student has saved the schedule of the next one. */
function withNextWeek(week: WeeklyPlannerSnapshot) {
  const ahead = weekAhead(week);
  return savedWithNext(ahead, { ...onScreen(ahead.next), acceptedPlan: ahead.next.plan }, week);
}

const FULL_WEEK = fullWeek();
const BOTH_WEEKS = withNextWeek(FULL_WEEK);

const DRAFT: CoursePlannerSnapshot = {
  selectedIds: [...defaultSelectedCourseIds],
  commitments: [
    ...demoWeeklyCommitments,
    {
      id: "student-task-1",
      title: "Choir",
      effort: "light",
      source: "student",
      meetings: [{ day: 1, startMinute: 1_080, endMinute: 1_439 }],
    },
  ],
};

/** What the file of a week reads as once `change` has been at its contents. */
function readChanged(week: WeeklyPlannerSnapshot, change: (file: never) => void) {
  const file = JSON.parse(plannerFile("weekly", week, NOW).text) as never;
  change(file);
  return readPlannerFile("weekly", JSON.stringify(file));
}

test("a week opens from its file exactly as it was saved", () => {
  const { plan } = FULL_WEEK;
  assert.ok(plan.unscheduled.length > 0 && plan.issues.length > 0);
  assert.ok(plan.blocks.some(({ id }) => id.includes("-started-")));
  const nextTuesday = Date.parse(at(TUESDAY, "10:05")) + 7 * 24 * 60 * 60_000;
  const weeks = [
    demoWeek(),
    currentWeek(NOW, "Asia/Kolkata"),
    FULL_WEEK,
    BOTH_WEEKS,
    newWeekAfter(FULL_WEEK, nextTuesday).week,
    ...Array.from({ length: 12 }, (_, seed) => {
      const { fixedEvents, tasks } = generatedWeek(seed + 1);
      const { settings } = demoWeek();
      return startingWeek(
        { coreFixedEvents: fixedEvents, drafts: [], routineExceptions: {}, settings, tasks },
        Date.parse(settings.horizonStartAt),
      );
    }),
  ];
  weeks.forEach((week, index) => {
    const { text } = plannerFile("weekly", week, NOW);
    assert.deepEqual(readPlannerFile("weekly", text), { state: JSON.parse(JSON.stringify(week)) }, `week ${index}`);
  });
});

test("a course draft opens from its file exactly as it was saved", () => {
  for (const draft of [DRAFT, { selectedIds: [], commitments: [] }]) {
    const { text } = plannerFile("courses", draft, NOW);
    assert.deepEqual(readPlannerFile("courses", text), { state: draft });
  }
});

test("a file is named after what it holds", () => {
  assert.equal(plannerFile("weekly", FULL_WEEK, NOW).name, "loadlens-week-2026-12-21.json");
  assert.equal(plannerFile("courses", DRAFT, NOW).name, "loadlens-courses-2026-12-23.json");
  const { state, ...about } = JSON.parse(plannerFile("courses", DRAFT, NOW).text) as Record<string, unknown>;
  assert.deepEqual(about, { app: "LoadLens", planner: "courses", schemaVersion: 1, savedAt: "2026-12-23T16:05:00.000Z" });
  assert.deepEqual(state, DRAFT);
});

test("a file that LoadLens did not save is refused", () => {
  const notes = JSON.stringify({ app: "Notes", planner: "weekly", schemaVersion: 1, state: demoWeek() });
  for (const text of ["", "Buy milk", "null", "[]", "{}", "42", "BEGIN:VCALENDAR", notes]) {
    assert.deepEqual(readPlannerFile("weekly", text), { problem: NOT_A_COPY }, text.slice(0, 40));
  }
});

test("a copy from when the AI explained its own plan loads without that", () => {
  const loaded = readChanged(BOTH_WEEKS, ({ state }: { state: WeeklyPlannerSnapshot }) => {
    for (const week of [state, state.nextWeek]) {
      Object.assign(week!, { claudeExplanation: { headline: "A calm week" }, claudeQualityScore: 91, claudeGenerationAttempts: 2 });
    }
  });
  assert.deepEqual(loaded, readChanged(BOTH_WEEKS, () => undefined));
});

test("a file of the other planner, or of a newer LoadLens, says so", () => {
  assert.deepEqual(readPlannerFile("weekly", plannerFile("courses", DRAFT, NOW).text), {
    problem: "This copy holds a course draft. Load it in the Course planner.",
  });
  assert.deepEqual(readPlannerFile("courses", plannerFile("weekly", demoWeek(), NOW).text), {
    problem: "This copy holds a week. Load it in the Weekly planner.",
  });
  assert.deepEqual(readChanged(demoWeek(), (file: { schemaVersion: number }) => { file.schemaVersion = 2; }), {
    problem: "This copy comes from a newer LoadLens. Reload this page, then load the copy again.",
  });
  for (const version of [0, "2", null, undefined]) {
    assert.deepEqual(
      readChanged(demoWeek(), (file: { schemaVersion: unknown }) => { file.schemaVersion = version; }),
      { problem: DAMAGED },
      String(version),
    );
  }
  assert.deepEqual(
    readChanged(demoWeek(), (file: { planner: string }) => { file.planner = "monthly"; }),
    { problem: DAMAGED },
  );
});

test("a week that LoadLens could not show or plan is refused", () => {
  type Week = WeeklyPlannerSnapshot & Record<string, unknown>;
  const changes: Array<[string, (week: Week) => unknown]> = [
    ["no such time zone", ({ settings }) => { settings.timezone = "Mars/Olympus_Mons"; }],
    ["a date that only browsers read", ({ settings }) => { settings.horizonStartAt = "December 21, 2026 08:00"; }],
    ["a date with no offset", ({ coreFixedEvents }) => { coreFixedEvents[0].startAt = "2026-12-21T08:00:00"; }],
    ["an event that ends before it starts", ({ coreFixedEvents: [first] }) => { first.endAt = first.startAt; }],
    ["an event of no known kind", ({ coreFixedEvents }) => { coreFixedEvents[0].category = "party" as never; }],
    ["two events with one id", ({ coreFixedEvents }) => { coreFixedEvents[1].id = coreFixedEvents[0].id; }],
    ["an event with a task's id", ({ coreFixedEvents, tasks }) => { coreFixedEvents[0].id = tasks[0].id; }],
    ["a draft with a task's id", ({ drafts, tasks }) => { drafts[0].id = tasks[0].id; }],
    ["an event with a meal's id", ({ coreFixedEvents }) => { coreFixedEvents[0].id = `routine-lunch-${MONDAY}`; }],
    ["the title of a cancelled class alone", (week) => { week.cancelled = ["Law seminar" as never]; }],
    ["a text as all that is cancelled", (week) => { week.cancelled = "Law seminar" as never; }],
    ["a cancelled class that ends before it starts", ({ cancelled }) => { cancelled![0].endAt = cancelled![0].startAt; }],
    ["a cancelled class that takes place as well", ({ cancelled }) => { cancelled!.push(LAB); }],
    ["a cancelled class with a task's id", ({ cancelled, tasks }) => { cancelled![0].id = tasks[0].id; }],
    ["a cancelled class with a meal's id", ({ cancelled }) => { cancelled![0].id = `routine-lunch-${MONDAY}`; }],
    ["a changed routine under another's id", ({ routineExceptions }) => {
      routineExceptions[`routine-lunch-${MONDAY}`] = { ...LAB, id: `routine-lunch-${TUESDAY}` };
    }],
    ["an event as a changed routine", ({ routineExceptions }) => { routineExceptions[LAB.id] = LAB; }],
    ["changed routines as a list", (week) => { week.routineExceptions = [] as never; }],
    ["a task without a confirmed estimate", ({ tasks }) => { tasks[0].estimateConfirmed = false; }],
    ["a task of 20 minutes", ({ tasks }) => { tasks[0].estimatedMinutes = 20; }],
    ["a task due before it starts", ({ tasks: [first] }) => { first.deadlineAt = first.earliestStartAt; }],
    ["a minimum block longer than its task", ({ tasks }) => {
      tasks[0].splitting = { allowed: true, minimumBlockMinutes: tasks[0].estimatedMinutes + 15 };
    }],
    ["a draft without a deadline", ({ drafts }) => { delete drafts[0].deadlineAt; }],
    ["a draft in no known state", ({ drafts }) => { drafts[0].confirmationState = "lost" as never; }],
    ["a block of no task", ({ plan }) => { plan.blocks[0].taskId = "nobody"; }],
    ["a block after the week", ({ plan }) => {
      plan.blocks[0].startAt = "2027-01-04T10:00:00-06:00";
      plan.blocks[0].endAt = "2027-01-04T11:00:00-06:00";
    }],
    ["a block that starts off the quarter hour", ({ plan: { blocks: [first] } }) => {
      first.startAt = new Date(Date.parse(first.startAt) + 7 * 60_000).toISOString();
    }],
    ["a block that ends off the quarter hour", ({ plan: { blocks: [first] } }) => {
      first.endAt = new Date(Date.parse(first.endAt) - 60_000).toISOString();
    }],
    ["work left over from no task", ({ plan }) => { plan.unscheduled[0].taskId = "nobody"; }],
    ["a plan without its numbers", ({ plan }) => { delete (plan as Partial<typeof plan>).metrics; }],
    ["an accepted plan without blocks", (week) => { delete (week.acceptedPlan as Partial<typeof week.plan>).blocks; }],
    ["a kept local plan of no task", (week) => { week.localPlan!.blocks[0].taskId = "nobody"; }],
    ["nothing as the kept local plan", (week) => { week.localPlan = null as never; }],
    ["a plan from nowhere", (week) => { week.planSource = "stars" as never; }],
    ["no tasks at all", (week) => { delete (week as Partial<Week>).tasks; }],
    ["one decision without a list", (week) => { week.calendarDecisions = "all" as never; }],
    ["a decision that is no text", (week) => { week.calendarDecisions = [7 as never]; }],
    ["a decision as long as a page", (week) => { week.calendarDecisions = ["x".repeat(201)]; }],
    ["more decisions than LoadLens keeps", (week) => { week.calendarDecisions = Array(501).fill("x"); }],
    ["a text as what came along", (week) => { week.handover = "all of it" as never; }],
    ["what came along from no week", (week) => { delete (week.handover as Partial<Handover>).endedWeek; }],
    ["what came along from a day that no calendar has", (week) => { week.handover!.endedWeek.dates[0] = "2026-02-30"; }],
    ["what came along from no known time zone", (week) => { week.handover!.endedWeek.timeZone = "Mars/Olympus_Mons"; }],
    ["what came along from a week planned perhaps", (week) => { week.handover!.isPlanned = "perhaps" as never; }],
    ["what came along without what is done", (week) => { delete (week.handover as Partial<Handover>).done; }],
    ["a title that came along and is no text", (week) => { week.handover!.repeated = [7 as never]; }],
    ["work that counts as done, by its title alone", (week) => { week.handover!.doneWork = ["Reading" as never]; }],
    ["a title as all work that counts as done", (week) => { week.handover!.doneWork = "Reading" as never; }],
    ["20 minutes of work that count as done", (week) => { week.handover!.doneWork![0].estimatedMinutes = 20; }],
    ["work that counts as done under an event's id", (week) => { week.handover!.doneWork![0].id = LAB.id; }],
    ["work that counts as done under a cancelled class's id", (week) => { week.handover!.doneWork![0].id = SEMINAR.id; }],
    ["work that counts as done under a draft's id", (week) => { week.handover!.doneWork![0].id = week.drafts[0].id; }],
    ["work that counts as done twice", (week) => { week.handover!.doneWork!.push(week.handover!.doneWork![0]); }],
    ["wishes that are no text", (week) => { week.wishes = ["x"] as never; }],
    ["wishes that say nothing", (week) => { week.wishes = " "; }],
    ["wishes longer than the field takes", (week) => { week.wishes = "x".repeat(501); }],
    ["a plan's wishes without what was read of them", ({ plan }) => { plan.wishes = { inWords: "Rest" } as never; }],
    ["a plan's wish of no known kind", ({ plan }) => { plan.wishes!.read[0].kind = "party" as never; }],
    ["a plan's wish for no task", ({ plan }) => {
      plan.wishes!.read[4] = { words: "Early", kind: "task-time", partOfDay: "morning" } as never;
    }],
  ];
  assert.ok("state" in readChanged(FULL_WEEK, () => undefined));
  for (const [name, change] of changes) {
    assert.deepEqual(readChanged(FULL_WEEK, ({ state }: { state: Week }) => { change(state); }), { problem: DAMAGED }, name);
  }
});

test("a week that is not Monday to Sunday is refused, also when nothing is planned in it", () => {
  const empty = currentWeek(NOW, DECEMBER_WEEK.timeZone);
  const read = (startAt: string, endAt: string) =>
    readChanged(empty, ({ state: { settings } }: { state: WeeklyPlannerSnapshot }) => {
      settings.horizonStartAt = startAt;
      settings.horizonEndAt = endAt;
    });
  assert.ok("state" in read(at(MONDAY, "08:00"), at(SUNDAY, "21:00")));
  assert.deepEqual(read(at(TUESDAY, "08:00"), at(SUNDAY, "21:00")), { problem: DAMAGED });
  assert.deepEqual(read(at(MONDAY, "08:00"), at(SATURDAY, "21:00")), { problem: DAMAGED });
});

test("a next week that LoadLens could not show, or that does not follow, is refused", () => {
  type Weeks = Required<WeeklyPlannerSnapshot>;
  const move = ({ settings }: { settings: Weeks["settings"] }, monday: string, sunday: string) => {
    settings.horizonStartAt = at(monday, "08:00");
    settings.horizonEndAt = at(sunday, "21:00");
  };
  // Nothing is planned in it, so only its dates can tell where it belongs.
  const empty = withNextWeek(currentWeek(NOW, DECEMBER_WEEK.timeZone));
  const dates: Array<[string, (weeks: Weeks) => unknown]> = [
    ["the current week again", ({ nextWeek }) => { move(nextWeek, MONDAY, SUNDAY); }],
    ["a week too late", ({ nextWeek }) => { move(nextWeek, "2027-01-04", "2027-01-10"); }],
    ["not a whole week", ({ nextWeek }) => { move(nextWeek, "2026-12-28", "2027-01-02"); }],
    ["the same dates in another time zone", ({ nextWeek }) => { nextWeek.settings.timezone = "America/Winnipeg"; }],
  ];
  const contents: Array<[string, (weeks: Weeks) => unknown]> = [
    ["no week at all", (weeks) => { weeks.nextWeek = null as never; }],
    ["a task of 20 minutes", ({ nextWeek }) => { nextWeek.tasks[0].estimatedMinutes = 20; }],
    ["a draft with a task's id", ({ drafts, nextWeek }) => { drafts[0].id = nextWeek.tasks[0].id; }],
    ["a block before the week", ({ nextWeek, plan }) => { nextWeek.plan.blocks[0] = { ...plan.blocks[0], taskId: nextWeek.tasks[0].id }; }],
  ];
  for (const [weeks, changes] of [[empty, dates], [BOTH_WEEKS, contents]] as const) {
    assert.ok("state" in readChanged(weeks, () => undefined));
    for (const [name, change] of changes) {
      assert.deepEqual(readChanged(weeks, ({ state }: { state: Weeks }) => { change(state); }), { problem: DAMAGED }, name);
    }
  }
});

test("a course draft that LoadLens could not show is refused", () => {
  const changes: Array<[string, (draft: CoursePlannerSnapshot) => unknown]> = [
    ["a course that is no id", (draft) => { draft.selectedIds = [7] as never; }],
    ["a course chosen twice", ({ selectedIds }) => { selectedIds.push(selectedIds[0]); }],
    ["two tasks with one id", ({ commitments }) => { commitments[1].id = commitments[0].id; }],
    ["a task on a Saturday", ({ commitments }) => { commitments[0].meetings[0].day = 5 as never; }],
    ["a task without a day", ({ commitments }) => { commitments[0].meetings = []; }],
    ["a task that ends before it starts", ({ commitments }) => { commitments[0].meetings[0].endMinute = 1; }],
    ["no tasks at all", (draft) => { delete (draft as Partial<CoursePlannerSnapshot>).commitments; }],
  ];
  for (const [name, change] of changes) {
    const file = JSON.parse(plannerFile("courses", DRAFT, NOW).text) as { state: CoursePlannerSnapshot };
    change(file.state);
    assert.deepEqual(readPlannerFile("courses", JSON.stringify(file)), { problem: DAMAGED }, name);
  }
});

/** Works out what the page needs to show a week and to replan it. */
function useWeek(week: PlannedWeek, now: number) {
  const input = schedulingInputOf(week);
  const dates = weekOf(week.settings);
  weekRangeLabel(dates);
  missedMeals(week.coreFixedEvents, week.routineExceptions, dates, now);
  selectWeeklyContextualPrompt(buildWeeklyCoachContext({ ...input, plan: planAsOf(input, week.plan, now) }, now));
  planAt(input, week.plan, now);
}

/** The same for both weeks of a planner, and what it needs to go on once the current one is over. */
function useWeeks(weeks: WeeklyPlannerSnapshot, now: number, isNextChanged: boolean) {
  const { handover, tasks } = weeks;
  for (const work of handover?.doneWork ?? []) {
    planAt(schedulingInputOf({ ...weeks, tasks: withWorkBack({ handover: handover!, tasks }, work, 0).tasks }), weeks.plan, now);
  }
  useWeek(isNextChanged ? weekAhead(weeks).next : weeks, now);
  const later = now + 7 * 24 * 60 * 60_000;
  if (weekIsOver(weeks.settings, later)) planAt(schedulingInputOf(newWeekAfter(weeks, later).week), null, later);
}

test("a file with any one value changed is refused, or its week still works", () => {
  const { drafts, settings } = demoWeekMovedTo(DECEMBER_WEEK);
  const [lunch] = withRoutines([], {}, DECEMBER_WEEK);
  const small = startingWeek({
    cancelled: [SEMINAR],
    coreFixedEvents: [LAB],
    drafts: drafts.slice(0, 1),
    routineExceptions: { [lunch.id]: { ...lunch, title: "Lunch with Sam" } },
    settings,
    tasks: [
      task("Essay", 60),
      task("Thesis", 1_440, { deadlineAt: at("2027-01-08", "17:00"), splitting: { allowed: false } }),
      task("Grant", 60, { earliestStartAt: NEXT_MONDAY, deadlineAt: at("2027-01-08", "17:00") }),
    ],
  }, Date.parse(settings.horizonStartAt));
  const wished = {
    ...small,
    plan: { ...small.plan, wishes: wishesFor("Essay") },
    wishes: WISHES,
    handover: { ...FULL_WEEK.handover!, doneWork: [task("Grant", 30, { splitting: { allowed: true, minimumBlockMinutes: 30 } })] },
  };
  const { text } = plannerFile("weekly", withNextWeek(wished), NOW);

  /** The place of every value in the file's week, objects and lists included, but not the numbers that a plan only shows. */
  const places = (value: unknown, place: string[]): string[][] => [
    place,
    ...(typeof value === "object" && value !== null && place[place.length - 1] !== "metrics"
      ? Object.entries(value).flatMap(([key, inner]) => places(inner, [...place, key]))
      : []),
  ];
  const wrong = [
    at(TUESDAY, "09:07"), "lab@school/2026-99-99", "", "x", "x".repeat(200), "routine-", "__proto__", "2026-12-21", "UTC",
    "2099-12-31T23:59:59Z", "2000-01-01T00:00:00Z", at(TUESDAY, "10:00"),
    -1, 0, 1, 7.5, 45, 1e15, null, true, [], {}, [null],
  ];
  // Both weeks pass the same checks. What the next one adds is its dates, and work that joins its tasks.
  const isWorthTrying = ([part, inner = "settings"]: string[]) =>
    part !== "nextWeek" || ["settings", "tasks"].includes(inner);
  let tried = 0;
  for (const place of places((JSON.parse(text) as { state: unknown }).state, []).slice(1).filter(isWorthTrying)) {
    for (const value of wrong) {
      const file = JSON.parse(text) as { state: Record<string, unknown> };
      const last = place[place.length - 1];
      const holder = place.slice(0, -1).reduce((inner, key) => inner[key] as Record<string, unknown>, file.state);
      holder[last] = value;
      const read = readPlannerFile("weekly", JSON.stringify(file));
      if ("problem" in read) continue;
      assert.doesNotThrow(
        () => useWeeks(read.state, NOW, place[0] === "nextWeek"),
        `${place.join(".")} = ${JSON.stringify(value).slice(0, 30)}`,
      );
      tried += 1;
      break; // One accepted value for each place is enough, the oddest first.
    }
  }
  assert.ok(tried > 40, `only ${tried} places took another value`);
});

test("a week with hundreds of events at the same time can be loaded, changed and saved", () => {
  const events = Array.from({ length: 400 }, (_, index) =>
    event(`event-${index}`, at(SATURDAY, "10:00"), at(SATURDAY, "11:00")));
  const read = readPlannerFile("weekly", plannerFile("weekly", { ...FULL_WEEK, coreFixedEvents: events }, NOW).text);
  assert.ok("state" in read);
  const week = { ...read.state, plan: planAt(schedulingInputOf(read.state), read.state.plan, NOW) };
  assert.equal(clashesOf(week.plan, events).length, 100, "a student cannot settle more of them at a time");
  assert.ok(plannerFile("weekly", week, NOW).text.length < LARGEST_PLANNER_FILE);
});

test("the largest file that LoadLens loads can be saved on the server", () => {
  const revision = { page: "x".repeat(40), save: 1_000_000 };
  const basis: SaveBasis = { owner: "x".repeat(16), replaces: revision, revision };
  const wrapped = (state: string) => JSON.stringify({ schemaVersion: 1, state, ...basis });
  const inFile = plannerFile("courses", { selectedIds: [], commitments: [] }, NOW).text.length;
  const largestState = "x".repeat(LARGEST_PLANNER_FILE - inFile);
  assert.ok(wrapped(largestState).length <= REQUEST_BODY_LIMITS.plannerState);
});
