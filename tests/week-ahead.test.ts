import assert from "node:assert/strict";
import test from "node:test";
import { waitingMinutes } from "../lib/loadlens/later-work.ts";
import { newWeekAfter, savedWithNext, weekAhead, withSameRepeats } from "../lib/loadlens/new-week.ts";
import type { PlannedWeek, WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { comparePlans } from "../lib/loadlens/plan-comparison.ts";
import { planAsOf, planAt, restOfWeek } from "../lib/loadlens/replan.ts";
import { minutesOf } from "../lib/loadlens/scheduling-helpers.ts";
import { schedulingInputOf } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, FlexibleTask, Plan } from "../lib/loadlens/types.ts";
import { withCancelled, withoutEvent, withPutBack, type WeekEvents } from "../lib/loadlens/week-events.ts";
import {
  at,
  DECEMBER_WEEK,
  event,
  MONDAY,
  onScreen,
  saved,
  SATURDAY,
  task,
  THURSDAY,
  SUNDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";

// The current week is December 21 to 27, 2026, in Chicago. The student looks
// at the one after it, December 28 to January 3, and plans it.
const NEXT_MONDAY = Date.parse(at("2026-12-28", "08:00"));
const NEXT_WEDNESDAY = Date.parse(at("2026-12-30", "10:07"));
const LATER = { deadlineAt: at("2027-01-08", "17:00") };
/** What the student has decided about their Canvas calendar. */
const DECISIONS = [`${at(THURSDAY, "12:00")} choir`];
const DAY = 86_400_000;

const statistics: FixedEvent = {
  ...event("Statistics", at(TUESDAY, "09:00"), at(TUESDAY, "10:15")),
  category: "class",
};
const dentist = event("Dentist", at(MONDAY, "10:00"), at(MONDAY, "11:00"));

function draft(id: string, deadlineAt?: string) {
  const source = { kind: "calendar", label: "Calendar" } as const;
  return { id, title: id, deadlineAt, source, confirmationState: "estimate-needed" as const };
}

function plannedMinutes({ blocks }: Plan, taskId: string) {
  return minutesOf(blocks.filter((block) => block.taskId === taskId));
}

function minutesById(tasks: FlexibleTask[]) {
  return Object.fromEntries(tasks.map(({ estimatedMinutes, id }) => [id, estimatedMinutes]));
}

/** What the planner saves once the student has changed something in next week. */
function planningAhead(before: WeeklyPlannerSnapshot, change: (next: PlannedWeek) => PlannedWeek = (next) => next) {
  const ahead = weekAhead(before);
  const { nextWeek, ...current } = savedWithNext(ahead, change({ ...onScreen(ahead.next), acceptedPlan: ahead.next.plan }), before);
  assert.ok(nextWeek);
  return { ...current, nextWeek };
}

/** A week with one more task, planned again from its beginning. */
function withTask(planned: PlannedWeek, added: FlexibleTask): PlannedWeek {
  const next = { ...planned, tasks: [...planned.tasks, added] };
  return { ...next, plan: planAt(schedulingInputOf(next), null, NEXT_MONDAY) };
}

// Only Monday and Tuesday have time for work, which is less than all of it needs.
const retreat = DECEMBER_WEEK.dates.slice(2).map((date) =>
  ({ ...event(`retreat-${date}`, at(date, "08:00"), at(date, "22:00")), title: "Retreat" }));
const busy = saved(week([
  task("essay", 300, LATER),
  task("thesis", 1_440, { ...LATER, priority: "should" }),
  task("lab", 60, { deadlineAt: at(TUESDAY, "17:00") }),
  task("poster", 1_440, { deadlineAt: at(TUESDAY, "17:00"), splitting: { allowed: false } }),
  task("reading", 60, { earliestStartAt: at("2027-01-01", "12:00"), deadlineAt: at("2027-01-02", "17:00") }),
], [statistics, dentist, ...retreat]), {
  drafts: [draft("quiz", at(SATURDAY, "17:00")), draft("project", LATER.deadlineAt), draft("someday")],
  calendarDecisions: DECISIONS,
});
const THESIS_THIS_WEEK = plannedMinutes(busy.plan, "thesis");

test("next week starts as if the current one had been followed to its end", () => {
  assert.ok(THESIS_THIS_WEEK > 0 && THESIS_THIS_WEEK < 1_440, `${THESIS_THIS_WEEK}`);
  const { next } = weekAhead(busy);
  assert.deepEqual(next, newWeekAfter(busy, NEXT_MONDAY).week);
  assert.deepEqual(next.coreFixedEvents.map(({ startAt, title }) => [title, startAt]), [
    ["Statistics", at("2026-12-29", "09:00")],
  ]);
  assert.deepEqual(minutesById(next.tasks), {
    thesis: 1_440 - THESIS_THIS_WEEK,
    reading: 60,
  });
  assert.deepEqual(next.drafts.map(({ id }) => id), ["project", "someday"]);
  assert.ok(next.plan.blocks.length > 0);
  assert.ok(next.plan.blocks.every(({ startAt }) => Date.parse(startAt) >= NEXT_MONDAY));
});

test("the current week keeps every block, and only the work that next week does not take over", () => {
  const { current } = weekAhead(busy);
  assert.deepEqual(current.plan.blocks, busy.plan.blocks);
  assert.deepEqual(minutesById(current.tasks), {
    essay: 300,
    thesis: THESIS_THIS_WEEK,
    lab: 60,
    // It is due this week, so next week cannot help it.
    poster: 1_440,
  });
  assert.deepEqual(current.plan.unscheduled.map(({ taskId }) => taskId), ["poster"]);
  assert.equal(waitingMinutes(busy.plan), 1_440 - THESIS_THIS_WEEK + 60);
  assert.equal(waitingMinutes(current.plan), 0);
  assert.equal(current.plan.metrics.unscheduledMustMinutes, 1_440);
  assert.deepEqual(
    [current.coreFixedEvents, current.drafts, current.settings],
    [busy.coreFixedEvents, busy.drafts, busy.settings],
  );

  // The numbers of a week in progress are worked out again, and agree.
  const thursday = Date.parse(at(THURSDAY, "10:07"));
  const asOfThursday = planAsOf(schedulingInputOf(current), current.plan, thursday);
  assert.equal(waitingMinutes(asOfThursday), 0);
  assert.equal(asOfThursday.metrics.scheduledMinutes, busy.plan.metrics.scheduledMinutes);
});

test("the local plan that an AI plan took the place of gives up the same work, and compares as before", () => {
  // The AI has the lab two hours later than the scheduler.
  const plan = {
    ...busy.plan,
    blocks: busy.plan.blocks.map((block) => block.taskId === "lab"
      ? { ...block, startAt: at(TUESDAY, "15:00"), endAt: at(TUESDAY, "16:00") }
      : block),
  };
  const { current } = weekAhead({ ...busy, plan, planSource: "claude", localPlan: busy.plan });
  assert.deepEqual(current.localPlan, weekAhead(busy).current.plan);
  const { moves } = comparePlans(schedulingInputOf(current), current.plan, current.localPlan);
  assert.deepEqual(moves.map(({ block }) => block.taskId), ["lab"]);
});

test("a current week that holds all of its work is left as it is", () => {
  const before = saved(week([task("essay", 300, LATER)], [statistics]));
  assert.equal(weekAhead(before).current, before);
  assert.deepEqual(weekAhead(before).next.tasks, []);
});

test("a planned next week is shown as the student left it", () => {
  const extra = task("extra", 120, { ...LATER, earliestStartAt: at("2026-12-28", "08:00") });
  const ahead = planningAhead(busy, (next) => ({ ...withTask(next, extra), planSource: "claude" }));
  const { current, next } = weekAhead(ahead);
  assert.deepEqual(next, { ...ahead.nextWeek, drafts: next.drafts, calendarDecisions: DECISIONS });
  assert.deepEqual(next.drafts.map(({ id }) => id), ["project", "someday"]);
  assert.equal(current, ahead);
});

test("looking at next week saves nothing, and its first change saves both weeks", () => {
  const ahead = weekAhead(busy);
  const shown = onScreen(ahead.next);
  assert.equal(JSON.stringify(savedWithNext(ahead, shown, busy)), JSON.stringify(busy));

  // A draft that the student removes there belongs to neither week, and neither does a decision about their calendar.
  const fewer = busy.drafts.slice(1);
  assert.deepEqual(savedWithNext(ahead, shown, { ...busy, drafts: fewer }), { ...busy, drafts: fewer });
  const calendarDecisions = [...DECISIONS, "2027-01-02T12:00:00-06:00 survey"];
  assert.deepEqual(savedWithNext(ahead, shown, { ...busy, calendarDecisions }), { ...busy, calendarDecisions });

  const changes: Array<Partial<PlannedWeek>> = [
    { tasks: [...shown.tasks] },
    { coreFixedEvents: [] },
    { routineExceptions: { "routine-lunch-2026-12-28": null } },
    { settings: { ...shown.settings, workRhythm: "night-owl" } },
    { plan: { ...shown.plan } },
    { acceptedPlan: shown.plan },
    { planSource: "claude" },
  ];
  for (const change of changes) {
    const nextWeek = { ...shown, ...change };
    assert.deepEqual(savedWithNext(ahead, nextWeek, busy), { ...ahead.current, nextWeek }, Object.keys(change).join());
  }

  // The same holds for a next week that is the student's own already.
  const own = planningAhead(busy);
  const again = weekAhead(own);
  assert.equal(JSON.stringify(savedWithNext(again, onScreen(again.next), own)), JSON.stringify(own));
});

test("a class or shift that comes into the current week also goes into a next week that is planned already", () => {
  const { nextWeek } = planningAhead(busy, (next) => ({
    ...withTask(next, task("club budget", 120, LATER)),
    planSource: "claude",
    localPlan: next.plan,
    wishes: "Keep Friday light",
  }));
  const chemistry: FixedEvent = {
    ...event("Chemistry", at(THURSDAY, "09:00"), at(THURSDAY, "11:00")),
    category: "class",
    source: {
      kind: "calendar",
      label: "Calendar",
      externalId: "chem@school",
      externalTime: `${at(THURSDAY, "09:00")}/${at(THURSDAY, "11:00")}`,
    },
  };
  const shift: FixedEvent = { ...event("Night shift", at(SATURDAY, "22:00"), at(SUNDAY, "02:00")), category: "work" };
  const birthday = event("Birthday", at(SATURDAY, "12:00"), at(SATURDAY, "15:00"));
  const before = busy.coreFixedEvents;
  const after = [...before, chemistry, birthday, shift];

  const now = Date.parse(at(WEDNESDAY, "10:07"));
  const found = withSameRepeats(nextWeek, { after: { coreFixedEvents: after }, before: { coreFixedEvents: before } }, now);
  assert.ok(found);
  assert.deepEqual([found.added, found.removed], [["Chemistry", "Night shift"], []]);
  // They are there as if the student had planned next week after they came.
  const { coreFixedEvents } = weekAhead({ ...busy, coreFixedEvents: after }).next;
  assert.deepEqual(coreFixedEvents.map(({ startAt, title }) => [title, startAt]), [
    ["Statistics", at("2026-12-29", "09:00")],
    ["Chemistry", at("2026-12-31", "09:00")],
    ["Night shift", at("2027-01-02", "22:00")],
  ]);
  const { cancelled, localPlan, ...rest } = nextWeek;
  assert.ok(localPlan && !cancelled);
  assert.deepEqual(found.week, {
    ...rest,
    coreFixedEvents,
    plan: planAt(schedulingInputOf({ ...nextWeek, coreFixedEvents }), null, now),
    planSource: "deterministic",
  });
});

test("a class that the student deletes leaves a next week that is planned already too", () => {
  const ahead = planningAhead(busy, (next) =>
    ({ ...withTask(next, task("club budget", 120, LATER)), planSource: "claude", localPlan: next.plan }));
  const [inNextWeek] = ahead.nextWeek.coreFixedEvents;
  const trip = event("Train", at("2026-12-31", "16:00"), at("2026-12-31", "18:00"));
  const now = Date.parse(at(WEDNESDAY, "10:07"));
  const after = { ...busy, ...withoutEvent(busy, statistics.id) };
  const others = { ...inNextWeek, id: "lecture", title: "Lecture" };

  // The student has moved it there, or it is cancelled there. It leaves all the same.
  const moved = { ...inNextWeek, startAt: at("2026-12-30", "16:00"), endAt: at("2026-12-30", "17:15") };
  const nextWeeks: WeekEvents[] = [
    { coreFixedEvents: [moved, trip], cancelled: [others] },
    { coreFixedEvents: [trip], cancelled: [inNextWeek, others] },
  ];
  for (const events of nextWeeks) {
    const nextWeek = { ...ahead.nextWeek, ...events };
    const found = withSameRepeats(nextWeek, { after, before: busy }, now);
    assert.ok(found);
    assert.deepEqual([found.added, found.removed], [[], ["Statistics"]]);
    const { acceptedPlan, cancelled, coreFixedEvents, localPlan, plan, planSource, tasks } = found.week;
    assert.deepEqual([cancelled, coreFixedEvents], [[others], [trip]]);
    assert.deepEqual([tasks, acceptedPlan], [nextWeek.tasks, nextWeek.acceptedPlan]);
    assert.deepEqual(plan, planAt(schedulingInputOf({ ...nextWeek, coreFixedEvents }), null, now));
    assert.deepEqual([planSource, localPlan], ["deterministic", undefined]);
  }

  // So does one that is cancelled this week, when a calendar has it no longer.
  const cancelled = withCancelled(busy, statistics.id);
  const given = withSameRepeats(ahead.nextWeek, { after: { ...cancelled, cancelled: [] }, before: cancelled }, now);
  assert.deepEqual(given?.removed, ["Statistics"]);
});

test("a class leaves a planned next week only when nothing of this week stands for it any more", () => {
  const now = Date.parse(at(WEDNESDAY, "10:07"));
  const seminar = (id: string, changes: Partial<FixedEvent> = {}): FixedEvent =>
    ({ ...event(id, at(THURSDAY, "09:00"), at(THURSDAY, "10:00")), title: "Seminar", category: "class", ...changes });
  const imported = seminar("imported-1", {
    source: { kind: "calendar", label: "Calendar", externalId: "seminar@school", externalTime: `${at(THURSDAY, "09:00")}/${at(THURSDAY, "10:00")}` },
  });
  /** The classes of a planned next week after each step, in which the current week gets these events. */
  const follow = (nextWeek: PlannedWeek, ...steps: FixedEvent[][]) => {
    let planned = nextWeek;
    return steps.slice(1).map((coreFixedEvents, step) => {
      const found = withSameRepeats(planned, { after: { coreFixedEvents }, before: { coreFixedEvents: steps[step] } }, now);
      planned = found?.week ?? planned;
      return planned.coreFixedEvents.map(({ id }) => id);
    });
  };
  const planning = (...events: FixedEvent[]) =>
    planningAhead(saved(week([], events)), (next) => withTask(next, task("club budget", 120, LATER))).nextWeek;

  // Typed in twice by mistake, before next week was planned and after.
  const [one, two] = [seminar("event-1"), seminar("event-2")];
  assert.deepEqual(follow(planning(one, two), [one, two], [two], []), [["event-2"], []]);
  assert.deepEqual(follow(planning(one), [one], [one, two], [two], []), [["event-1"], ["event-1"], []]);
  assert.deepEqual(follow(planning(one), [one, two], [one], []), [["event-1"], []]);
  // From the calendar and typed in, where next week has it from the calendar.
  assert.deepEqual(follow(planning(imported), [imported, two], [two], []), [["imported-1"], []]);
  assert.deepEqual(follow(planning(imported), [imported, two], [imported], []), [["imported-1"], []]);
  // Next week can have it twice too, and then neither is left alone.
  const typedInThere = { ...planning(one), coreFixedEvents: planning(one, two).coreFixedEvents.map((copy, index) => ({ ...copy, id: `there-${index}` })) };
  assert.deepEqual(follow(typedInThere, [one, two], [two], []), [["there-0", "there-1"], []]);

  // One that begins later or takes longer is another.
  for (const changes of [{ startAt: at(THURSDAY, "09:30") }, { endAt: at(THURSDAY, "11:00") }]) {
    assert.deepEqual(follow(planning(one), [one], [one, seminar("event-2", changes)]), [["event-1", "event-2"]]);
  }

  // What has the same title and times by chance, but is no class, does not hold it.
  const reminder = seminar("event-3", { category: "personal" });
  assert.deepEqual(follow(planning(one), [one, reminder], [reminder]), [[]]);
  // Nor does a date that the calendar has moved to a later week, and next week keeps its class when that is deleted.
  const inJanuary = seminar("imported-2", { startAt: at("2027-01-07", "09:00"), endAt: at("2027-01-07", "10:00") });
  assert.deepEqual(follow(planning(one), [one, inJanuary], [inJanuary]), [[]]);
  assert.deepEqual(follow(planning(one), [one, inJanuary], [one]), [["event-1"]]);

  // One that the student only changes stays as it is in next week.
  assert.deepEqual(follow(planning(one), [one], [seminar("event-1", { category: "personal" })]), [["event-1"]]);
  // The class of next week that they have made an exam is theirs.
  const planned = planning(one);
  const exam = { ...planned, coreFixedEvents: planned.coreFixedEvents.map((copy) => ({ ...copy, title: "Midterm", category: "exam" as const })) };
  assert.deepEqual(follow(exam, [one], []), [["event-1"]]);
});

test("what next week holds already, or what does not repeat, leaves a planned next week as it is", () => {
  const calendar = { kind: "calendar", label: "Calendar" } as const;
  const lab: FixedEvent = {
    ...event("Lab", at(THURSDAY, "13:00"), at(THURSDAY, "15:00")),
    category: "class",
    source: { ...calendar, externalId: "lab@school", externalTime: `${at(THURSDAY, "13:00")}/${at(THURSDAY, "15:00")}` },
  };
  const [labNextWeek] = weekAhead({ ...busy, coreFixedEvents: [lab] }).next.coreFixedEvents;
  const typedIn: FixedEvent = { ...event("Seminar", at("2027-01-01", "09:00"), at("2027-01-01", "10:00")), category: "class" };
  const onceInJanuary = { id: "imported-2", startAt: at("2027-01-08", "13:00"), endAt: at("2027-01-08", "15:00") };
  const { nextWeek } = planningAhead(busy, (next) => ({
    ...next,
    coreFixedEvents: [
      // The student has moved Statistics there. They have taken the lab from their calendar there too, and moved it.
      ...next.coreFixedEvents.map((known) => ({ ...known, startAt: at("2026-12-30", "16:00"), endAt: at("2026-12-30", "17:15") })),
      { ...labNextWeek, id: "imported-1", startAt: at("2026-12-31", "15:00"), endAt: at("2026-12-31", "17:00") },
      typedIn,
    ],
  }));
  const before = busy.coreFixedEvents;
  const others = before.filter(({ id }) => id !== statistics.id);
  const now = Date.parse(at(WEDNESDAY, "10:07"));
  const moved = [...others, { ...statistics, startAt: at(WEDNESDAY, "09:00"), endAt: at(WEDNESDAY, "10:15") }];
  const changes: Array<[string, FixedEvent[], FixedEvent[]]> = [
    ["nothing", before, before],
    ["an event that happens once", before, [...before, event("Birthday", at(SATURDAY, "12:00"), at(SATURDAY, "15:00"))]],
    ["an event that happens once and is deleted", before, before.filter(({ id }) => id !== dentist.id)],
    ["a class at another time", before, moved],
    ["a class that comes back", others, before],
    ["a class that is one again", [...others, { ...statistics, category: "personal" }], before],
    ["the calendar's class of this week", before, [...before, lab]],
    ["a date of a class that its calendar has moved to a later week", before, [
      ...before,
      { ...lab, ...onceInJanuary, title: "Recitation", source: { ...lab.source, externalId: "recitation@school" } },
    ]],
    ["the same class typed in", before, [...before, { ...typedIn, id: "event-2", startAt: at("2026-12-25", "09:00"), endAt: at("2026-12-25", "10:00") }]],
  ];
  for (const [name, earlier, later] of changes) {
    assert.equal(
      withSameRepeats(nextWeek, { after: { coreFixedEvents: later }, before: { coreFixedEvents: earlier } }, now),
      null,
      name,
    );
  }
  const withoutClasses = { ...nextWeek, coreFixedEvents: [] };
  assert.equal(
    withSameRepeats(withoutClasses, { after: { coreFixedEvents: moved }, before: busy }, now),
    null,
    "a class that the student has taken out of next week comes back when it moves",
  );
  // A class that is cancelled this week takes place next week as before, and the other way round.
  const cancelled = withCancelled(busy, statistics.id);
  for (const planned of [nextWeek, withoutClasses, { ...nextWeek, ...withCancelled(nextWeek, statistics.id) }]) {
    assert.equal(withSameRepeats(planned, { after: cancelled, before: busy }, now), null);
    assert.equal(withSameRepeats(planned, { after: withPutBack(cancelled, statistics.id), before: cancelled }, now), null);
  }

  const seminar = { ...typedIn, id: "event-2", startAt: at("2026-12-25", "13:00"), endAt: at("2026-12-25", "14:00") };
  const asPersonal = [...before, { ...seminar, category: "personal" as const }];
  const found = withSameRepeats(
    nextWeek,
    { after: { coreFixedEvents: [...before, seminar] }, before: { coreFixedEvents: asPersonal } },
    now,
  );
  assert.deepEqual(found?.week.coreFixedEvents.at(-1), { ...seminar, startAt: at("2027-01-01", "13:00"), endAt: at("2027-01-01", "14:00") });
});

test("what came along from the week before belongs to the current week alone", () => {
  const { handover } = newWeekAfter(busy, NEXT_WEDNESDAY);
  const before = { ...busy, handover };
  const ahead = weekAhead(before);
  assert.equal("handover" in ahead.next, false);
  const shown = onScreen(ahead.next);
  for (const nextWeek of [shown, { ...shown, tasks: [] }]) {
    assert.equal(savedWithNext(ahead, nextWeek, before).handover, handover);
  }
  for (const over of [before, { ...before, nextWeek: shown }]) {
    assert.equal("handover" in newWeekAfter(over, NEXT_WEDNESDAY).week, false);
  }
});

test("once the current week is over, the week that the student planned takes its place", () => {
  const seminar: FixedEvent = { ...event("Seminar", at("2026-12-31", "13:00"), at("2026-12-31", "14:00")), category: "class" };
  const nextWeek = { ...onScreen(weekAhead(busy).next), cancelled: [seminar], planSource: "claude" as const };
  const ahead = planningAhead(busy, () => ({ ...nextWeek, acceptedPlan: nextWeek.plan }));
  const { handover, week: opened } = newWeekAfter(ahead, NEXT_WEDNESDAY);
  assert.deepEqual(opened, { ...ahead.nextWeek, drafts: opened.drafts, calendarDecisions: DECISIONS });
  assert.equal("nextWeek" in opened, false);
  assert.equal(handover.isPlanned, true);
  // The classes came along when the student planned it.
  assert.deepEqual(handover.repeated, []);
  assert.deepEqual([handover.stillToDo, handover.oneOff], [[], ["Dentist", "Retreat"]]);
  // The thesis goes on in the new week.
  assert.deepEqual(handover.done, ["essay"]);
  assert.deepEqual(handover.tooLate, ["poster", "quiz"]);

  assert.equal(newWeekAfter(busy, NEXT_WEDNESDAY).handover.isPlanned, false);
});

test("work left over since then joins the planned week, whose started blocks stay", () => {
  const ahead = planningAhead(busy);
  const later = task("club budget", 120, LATER);
  const longer = ahead.tasks.map((item) => item.id === "thesis" ? { ...item, estimatedMinutes: item.estimatedMinutes + 90 } : item);
  const { handover, week: opened } = newWeekAfter({ ...ahead, tasks: [...longer, later] }, NEXT_WEDNESDAY);
  assert.deepEqual(minutesById(opened.tasks), {
    thesis: minutesById(ahead.nextWeek.tasks).thesis + 90,
    reading: 60,
    "club budget": 120,
  });
  assert.deepEqual(handover.stillToDo, ["thesis", "club budget"]);
  assert.deepEqual(opened.plan, planAt(schedulingInputOf(opened), ahead.nextWeek.plan, NEXT_WEDNESDAY));
  const started = ahead.nextWeek.plan.blocks.filter(({ startAt }) => Date.parse(startAt) < NEXT_WEDNESDAY);
  assert.ok(started.length > 0);
  assert.deepEqual(
    opened.plan.blocks.slice(0, started.length).map(({ endAt, startAt, taskId }) => [taskId, startAt, endAt]),
    started.map(({ endAt, startAt, taskId }) => [taskId, startAt, endAt]),
  );
});

test("a planned week that gets more work has a local plan, and its saved schedule stays to compare with", () => {
  const ahead = planningAhead(busy, (next) =>
    ({ ...next, acceptedPlan: next.plan, planSource: "claude", localPlan: next.plan }));
  assert.equal(newWeekAfter(ahead, NEXT_WEDNESDAY).week.localPlan, ahead.nextWeek.localPlan);
  const { week: opened } = newWeekAfter({ ...ahead, tasks: [...ahead.tasks, task("club budget", 120, LATER)] }, NEXT_WEDNESDAY);
  assert.equal(opened.planSource, "deterministic");
  assert.equal("localPlan" in opened, false);
  assert.equal(opened.acceptedPlan, ahead.nextWeek.acceptedPlan);
});

test("what the student wrote about a week's plan stays with that week", () => {
  const wishful: WeeklyPlannerSnapshot = { ...busy, wishes: "No work on Sunday" };
  assert.equal("wishes" in weekAhead(wishful).next, false);
  assert.equal("wishes" in newWeekAfter(wishful, NEXT_WEDNESDAY).week, false);

  const ahead = planningAhead(wishful, (next) => ({ ...next, wishes: "Keep Friday light" }));
  assert.deepEqual([ahead.wishes, ahead.nextWeek.wishes], ["No work on Sunday", "Keep Friday light"]);
  assert.equal(weekAhead(ahead).next.wishes, "Keep Friday light");
  const more = { ...ahead, tasks: [...ahead.tasks, task("club budget", 120, LATER)] };
  for (const before of [ahead, more]) {
    assert.equal(newWeekAfter(before, NEXT_WEDNESDAY).week.wishes, "Keep Friday light");
  }
});

test("a student who was away for the planned week too goes on from it", () => {
  const moved = { ...statistics, startAt: at("2026-12-29", "13:00"), endAt: at("2026-12-29", "14:15") };
  const trip = event("Train", at("2026-12-31", "16:00"), at("2026-12-31", "18:00"));
  const far = { deadlineAt: at("2027-01-29", "17:00") };
  const ahead = planningAhead(busy, (next) => ({
    ...withTask(next, task("grant", 1_440, { ...far, splitting: { allowed: false } })),
    coreFixedEvents: [moved, trip],
  }));
  assert.equal(plannedMinutes(ahead.nextWeek.plan, "thesis"), 1_440 - THESIS_THIS_WEEK);
  const forgotten = [
    task("club budget", 120, far),
    task("fees", 60, { deadlineAt: at("2027-01-01", "12:00") }),
    task("grant", 60, far),
  ];
  const { handover, week: opened } = newWeekAfter(
    { ...ahead, tasks: [...ahead.tasks, ...forgotten] },
    Date.parse(at("2027-01-06", "10:07")),
  );
  assert.deepEqual(handover.endedWeek.dates[0], "2026-12-28");
  assert.deepEqual(opened.calendarDecisions, DECISIONS);
  assert.deepEqual([handover.isPlanned, handover.repeated, handover.oneOff], [false, ["Statistics"], ["Train"]]);
  assert.deepEqual(opened.coreFixedEvents.map(({ startAt }) => startAt), [at("2027-01-05", "13:00")]);
  // The thesis was planned to its end in the week that is over now, and the grant never got any time.
  assert.deepEqual(minutesById(opened.tasks), { grant: 1_440, "club budget": 120 });
  assert.deepEqual([handover.done, handover.tooLate], [["thesis"], ["poster", "fees", "quiz"]]);
  // Work that counts as done in either week can come back, and the thesis was planned in both.
  assert.deepEqual(minutesById(handover.doneWork ?? []), { essay: 300, thesis: 1_440 });
});

test("work that joins a task in the planned week gets blocks that its new length can be divided into", () => {
  // 90 minutes are planned next week. An hour more makes 150, which no two blocks of 90 to 120 add up to.
  const inBlocksOf90 = { ...LATER, splitting: { allowed: true, minimumBlockMinutes: 90 } as const };
  const ahead = planningAhead(busy, (next) => ({ ...next, tasks: [task("report", 90, inBlocksOf90)] }));
  const { week: opened } = newWeekAfter({ ...ahead, tasks: [task("report", 60, inBlocksOf90)] }, NEXT_WEDNESDAY);
  assert.deepEqual(minutesById(opened.tasks), { report: 150 });
  assert.deepEqual(opened.tasks[0].splitting, { allowed: true, minimumBlockMinutes: 75 });
  assert.equal(plannedMinutes(opened.plan, "report"), 150);
});

test("a task that got longer in both weeks still holds no more than a task can", () => {
  const ahead = planningAhead(busy, (next) => ({ ...next, tasks: [task("thesis", 1_200, LATER)] }));
  const tasks = ahead.tasks.map((item) => item.id === "thesis" ? { ...item, estimatedMinutes: 1_440 } : item);
  const { week: opened } = newWeekAfter({ ...ahead, tasks }, NEXT_WEDNESDAY);
  assert.deepEqual(minutesById(opened.tasks), { thesis: 1_440 });
});

test("whatever the week, looking ahead loses no work and plans none twice", () => {
  let moved = 0;
  let stayed = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = seeded(seed);
    const input = generatedWeek(seed);
    const before = saved({
      ...input,
      // Weeks with too much to do, and deadlines up to two weeks after them.
      tasks: input.tasks.map((generated): FlexibleTask => ({
        ...generated,
        estimatedMinutes: random() < 0.5 ? generated.estimatedMinutes : 1_440,
        splitting: { allowed: true, minimumBlockMinutes: 15 },
        deadlineAt: random() < 0.3
          ? generated.deadlineAt
          : new Date(Date.parse(input.settings.horizonEndAt) + random() * 14 * DAY).toISOString(),
      })),
    });
    const { current, next } = weekAhead(before);
    const nextMonday = Date.parse(next.settings.horizonStartAt);
    const [inCurrent, inNext] = [minutesById(current.tasks), minutesById(next.tasks)];

    assert.deepEqual(current.plan.blocks, before.plan.blocks, `seed ${seed}`);
    for (const { deadlineAt, estimatedMinutes, id } of before.tasks) {
      const label = `seed ${seed}: ${id}`;
      const left = estimatedMinutes - plannedMinutes(before.plan, id);
      const goesOn = Date.parse(deadlineAt) > nextMonday;
      assert.equal((inCurrent[id] ?? 0) + (inNext[id] ?? 0), estimatedMinutes, label);
      assert.equal(inNext[id] ?? 0, goesOn ? left : 0, label);
      const unscheduled = current.plan.unscheduled.find(({ taskId }) => taskId === id)?.remainingMinutes ?? 0;
      assert.equal(unscheduled, goesOn ? 0 : left, label);
      if (left > 0 && goesOn) moved += 1;
      if (left > 0 && !goesOn) stayed += 1;
    }
    // The shorter tasks can still be planned again, and followed to the end nothing of them is left over.
    planAt(schedulingInputOf(current), current.plan, Date.parse(before.settings.horizonStartAt) + 3 * DAY);
    const { week: opened } = newWeekAfter({ ...current, nextWeek: next }, nextMonday);
    assert.deepEqual(opened.tasks, next.tasks, `seed ${seed}`);
    assert.equal(opened.plan, next.plan, `seed ${seed}`);
    assert.deepEqual(restOfWeek(schedulingInputOf(opened), opened.plan, nextMonday).started, []);
  }
  assert.ok(moved > 20 && stayed > 20, `${moved} moved, ${stayed} stayed`);
});

test("next week is the calendar's next, also when the clocks change in between", () => {
  const [startAt, endAt] = ["2027-03-15T08:00:00-05:00", "2027-03-15T09:00:00-05:00"];
  const firstHour = task("first hour", 60, { earliestStartAt: startAt, deadlineAt: endAt });
  const march = saved({
    ...week([firstHour]),
    settings: { ...week([]).settings, horizonStartAt: "2027-03-08T08:00:00-06:00", horizonEndAt: "2027-03-14T21:00:00-05:00" },
  });
  const { plan, settings } = weekAhead(march).next;
  assert.deepEqual([settings.horizonStartAt, settings.horizonEndAt], [startAt, "2027-03-21T21:00:00-05:00"]);
  assert.deepEqual(
    plan.blocks.map((block) => [Date.parse(block.startAt), Date.parse(block.endAt)]),
    [[Date.parse(startAt), Date.parse(endAt)]],
  );
});
