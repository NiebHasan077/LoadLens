import assert from "node:assert/strict";
import test from "node:test";
import { createDemoScenario } from "../lib/loadlens/fixtures.ts";
import { newWeekAfter, weekAhead, weekIsOver, withWorkBack } from "../lib/loadlens/new-week.ts";
import { isWeeklyPlannerSnapshot, type Handover, type WeeklyPlannerSnapshot } from "../lib/loadlens/persistence.ts";
import { studyHours, weekOf } from "../lib/loadlens/planner-week.ts";
import { planAt, withBlockEnding } from "../lib/loadlens/replan.ts";
import { withRoutines } from "../lib/loadlens/routines.ts";
import { minutesOf, roundUpToSlot } from "../lib/loadlens/scheduling-helpers.ts";
import { planWeek, schedulingInputOf } from "../lib/loadlens/starting-week.ts";
import type { FixedEvent, FlexibleTask } from "../lib/loadlens/types.ts";
import {
  at,
  DECEMBER_WEEK,
  event,
  FRIDAY,
  MONDAY,
  SATURDAY,
  saved,
  SUNDAY,
  task,
  THURSDAY,
  TUESDAY,
  WEDNESDAY,
  week,
} from "./helpers/december-week.ts";
import { generatedWeek, seeded } from "./helpers/generated-week.ts";
import { asLocalTimes } from "./helpers/moved-week.ts";

// The student's saved week is December 21 to 27, 2026, in Chicago, and they
// come back on the Wednesday after it, unless a test says otherwise.
const NOW = Date.parse(at("2026-12-30", "10:07"));
const DAY = 86_400_000;

function kind(category: FixedEvent["category"], fixedEvent: FixedEvent): FixedEvent {
  return { ...fixedEvent, category };
}

test("a week is over once none of its study hours are left, and the demo week never is", () => {
  const { settings } = week([]);
  assert.equal(weekIsOver(settings, Date.parse(at(SUNDAY, "20:45"))), false);
  assert.equal(weekIsOver(settings, Date.parse(at(SUNDAY, "20:46"))), true);
  assert.equal(weekIsOver(createDemoScenario().settings, NOW), false);
});

test("classes and work shifts come along to the same weekday and local time, and one-off events stay behind", () => {
  const events = [
    kind("class", event("Statistics", at(MONDAY, "09:00"), at(MONDAY, "10:15"))),
    kind("class", { ...event("Statistics", at(THURSDAY, "09:00"), at(THURSDAY, "10:15")), id: "statistics-2" }),
    kind("work", event("Night shift", at(SATURDAY, "22:00"), at(SUNDAY, "02:00"))),
    kind("exam", event("Midterm", at(TUESDAY, "13:00"), at(TUESDAY, "15:00"))),
    kind("meeting", event("Advisor", at(WEDNESDAY, "11:00"), at(WEDNESDAY, "11:30"))),
    kind("personal", event("Dentist", at(FRIDAY, "10:00"), at(FRIDAY, "11:00"))),
    kind("travel", event("Train", at(FRIDAY, "16:00"), at(FRIDAY, "18:00"))),
  ];
  const { handover, week: next } = newWeekAfter(saved(week([], events)), NOW);
  assert.deepEqual(next.coreFixedEvents, [
    { ...events[0], startAt: at("2026-12-28", "09:00"), endAt: at("2026-12-28", "10:15") },
    { ...events[1], startAt: at("2026-12-31", "09:00"), endAt: at("2026-12-31", "10:15") },
    { ...events[2], startAt: at("2027-01-02", "22:00"), endAt: at("2027-01-03", "02:00") },
  ]);
  assert.deepEqual(handover.repeated, ["Statistics", "Night shift"]);
  assert.deepEqual(handover.oneOff, ["Midterm", "Advisor", "Dentist", "Train"]);
  assert.deepEqual(handover.endedWeek, DECEMBER_WEEK);

  // Months later the clocks have changed, and the class is still at 9 AM.
  const april = newWeekAfter(saved(week([], events)), Date.parse("2027-04-07T10:00:00-05:00")).week;
  assert.deepEqual(
    [april.coreFixedEvents[0].startAt, april.coreFixedEvents[0].endAt],
    ["2027-04-05T09:00:00-05:00", "2027-04-05T10:15:00-05:00"],
  );
});

test("a night shift keeps its length when the clocks skip its hour", () => {
  const shift = kind("work", event("Night shift", at(SUNDAY, "02:00"), at(SUNDAY, "03:00")));
  const { week: next } = newWeekAfter(saved(week([], [shift])), Date.parse("2027-03-10T10:00:00-06:00"));
  assert.deepEqual(
    [next.coreFixedEvents[0].startAt, next.coreFixedEvents[0].endAt],
    ["2027-03-14T03:00:00-05:00", "2027-03-14T04:00:00-05:00"],
  );
});

test("an event that is not over yet stays where it is", () => {
  const events = [
    kind("personal", event("Dentist", at("2026-12-31", "14:00"), at("2026-12-31", "15:00"))),
    kind("personal", event("Call", at("2026-12-30", "10:00"), at("2026-12-30", "10:30"))),
    kind("class", event("Moved lecture", at("2027-01-05", "09:00"), at("2027-01-05", "10:00"))),
  ];
  const { handover, week: next } = newWeekAfter(saved(week([], events)), NOW);
  assert.deepEqual(next.coreFixedEvents, events);
  assert.deepEqual([handover.repeated, handover.oneOff], [[], []]);
});

test("a shift late on Sunday comes along even when the new week opens before it begins", () => {
  const shift = kind("work", event("Night shift", at(SUNDAY, "22:00"), at("2026-12-28", "02:00")));
  const call = kind("personal", event("Call", at(SUNDAY, "22:00"), at(SUNDAY, "22:30")));
  const { handover, week: next } = newWeekAfter(saved(week([], [shift, call])), Date.parse(at(SUNDAY, "21:10")));
  assert.deepEqual(next.coreFixedEvents, [
    { ...shift, startAt: at("2027-01-03", "22:00"), endAt: at("2027-01-04", "02:00") },
    call,
  ]);
  assert.deepEqual([handover.repeated, handover.oneOff], [["Night shift"], []]);
});

test("changes to meals and commutes come along to the same weekday", () => {
  const routineExceptions = {
    [`routine-dinner-${TUESDAY}`]: {
      ...event("Late dinner", at(TUESDAY, "20:00"), at(TUESDAY, "20:30")),
      id: `routine-dinner-${TUESDAY}`,
    },
    [`routine-lunch-${WEDNESDAY}`]: null,
  };
  const { week: next } = newWeekAfter(saved(week([]), { routineExceptions }), NOW);
  const routines = withRoutines(next.coreFixedEvents, next.routineExceptions, weekOf(next.settings));
  const find = (id: string) => routines.find((routine) => routine.id === id);
  assert.deepEqual(find("routine-dinner-2026-12-29"), {
    ...routineExceptions[`routine-dinner-${TUESDAY}`],
    id: "routine-dinner-2026-12-29",
    startAt: at("2026-12-29", "20:00"),
    endAt: at("2026-12-29", "20:30"),
  });
  assert.equal(find("routine-lunch-2026-12-30"), undefined);
  assert.equal(find("routine-lunch-2026-12-31")?.title, "Lunch");
});

test("a changed commute comes along only with the trip it belongs to", () => {
  const campus = (category: FixedEvent["category"], date: string, id: string, from: string, to: string): FixedEvent =>
    ({ ...kind(category, event(id, at(date, from), at(date, to))), location: "campus" });
  const events = [
    campus("meeting", TUESDAY, "Appointment", "09:00", "09:30"),
    campus("class", TUESDAY, "Seminar", "14:00", "15:15"),
    campus("class", WEDNESDAY, "Lecture", "10:00", "11:15"),
  ];
  const ride = (date: string, from: string, to: string) => ({
    ...event("Commute by car", at(date, from), at(date, to)),
    id: `routine-commute-in-${date}-1`,
  });
  const { week: next } = newWeekAfter(saved(week([], events), {
    routineExceptions: {
      // Both belong to the appointment, which stays behind.
      [`routine-commute-in-${TUESDAY}-1`]: ride(TUESDAY, "08:45", "09:00"),
      [`routine-commute-out-${TUESDAY}-1`]: null,
      [`routine-commute-in-${WEDNESDAY}-1`]: ride(WEDNESDAY, "09:45", "10:00"),
    },
  }), NOW);
  assert.deepEqual(next.routineExceptions, {
    "routine-commute-in-2026-12-30-1": ride("2026-12-30", "09:45", "10:00"),
  });
});

test("a class that was cancelled takes place again in the week after, with the commute that the student has changed", () => {
  const lecture = { ...kind("class", event("Lecture", at(WEDNESDAY, "10:00"), at(WEDNESDAY, "11:15"))), location: "campus" as const };
  const shift = kind("work", event("Shift", at(FRIDAY, "14:00"), at(FRIDAY, "18:00")));
  const ride = (date: string) => ({
    ...event("Commute by car", at(date, "09:45"), at(date, "10:00")),
    id: `routine-commute-in-${date}-1`,
  });
  const { handover, week: next } = newWeekAfter(saved(week([], [shift]), {
    cancelled: [lecture],
    routineExceptions: { [`routine-commute-in-${WEDNESDAY}-1`]: ride(WEDNESDAY) },
  }), NOW);
  assert.deepEqual(next.coreFixedEvents, [
    { ...shift, startAt: at("2027-01-01", "14:00"), endAt: at("2027-01-01", "18:00") },
    { ...lecture, startAt: at("2026-12-30", "10:00"), endAt: at("2026-12-30", "11:15") },
  ]);
  assert.equal("cancelled" in next, false);
  assert.deepEqual(next.routineExceptions, { "routine-commute-in-2026-12-30-1": ride("2026-12-30") });
  assert.deepEqual([handover.repeated, handover.oneOff], [["Shift", "Lecture"], []]);
});

test("what is left of each task comes along while there is time before its deadline", () => {
  const later = { deadlineAt: at("2027-01-15", "17:00") };
  const before = saved(week([
    task("essay", 300, later),
    task("thesis", 100 * 60, { ...later, priority: "should" }),
    task("reading", 60, { earliestStartAt: at("2027-01-01", "12:00"), deadlineAt: at("2027-01-02", "17:00") }),
    task("lab", 60, { deadlineAt: at(TUESDAY, "17:00") }),
    task("poster", 30 * 60, { deadlineAt: at(TUESDAY, "17:00") }),
  ]));
  const planned = (id: string) => minutesOf(before.plan.blocks.filter((block) => block.taskId === id));
  assert.deepEqual([planned("essay"), planned("reading"), planned("lab")], [300, 0, 60]);
  assert.ok(planned("thesis") > 0 && planned("poster") > 0 && planned("poster") < 30 * 60);

  const { handover, week: next } = newWeekAfter(before, NOW);
  assert.deepEqual(next.tasks, [
    // It could have started last week. The Coach changes only tasks that start in the week it shows.
    { ...before.tasks[1], estimatedMinutes: 100 * 60 - planned("thesis"), earliestStartAt: at("2026-12-28", "08:00") },
    before.tasks[2],
  ]);
  assert.deepEqual(
    [handover.stillToDo, handover.done, handover.tooLate],
    [["thesis", "reading"], ["essay"], ["poster"]],
  );
  // What counts as done and is still due can be taken back, also of a task that goes on.
  assert.deepEqual(handover.doneWork, ["essay", "thesis"].map((id, index) => ({
    ...before.tasks[index], estimatedMinutes: planned(id), earliestStartAt: at("2026-12-28", "08:00"),
  })));
});

test("work that a new week counts as done comes back, all of it or the part that was not done", () => {
  const later = { deadlineAt: at("2027-01-15", "17:00") };
  // Only Monday and Tuesday have time for work, which is less than the thesis needs.
  const retreat = DECEMBER_WEEK.dates.slice(2).map((date) => event(`retreat ${date}`, at(date, "08:00"), at(date, "22:00")));
  const before = saved(week([task("essay", 300, later), task("thesis", 1_440, { ...later, priority: "should" })], retreat));
  const { handover, week: next } = newWeekAfter(before, NOW);
  const [essay, thesis] = handover.doneWork ?? [];
  const begun = { handover, tasks: next.tasks };
  assert.deepEqual(next.tasks.map(({ id }) => id), ["thesis"]);
  assert.ok(thesis.estimatedMinutes > 60);

  // None of the essay was done, so it is to do as it was, and nothing of it is left to correct.
  const allBack = withWorkBack(begun, essay, 0);
  assert.deepEqual(allBack.tasks, [next.tasks[0], essay]);
  assert.deepEqual(allBack.handover, { ...handover, stillToDo: ["thesis", "essay"], done: [], doneWork: [thesis] });

  // An hour and a half of it was done, which stays named as done.
  const partBack = withWorkBack(begun, essay, 90);
  assert.deepEqual(partBack.tasks[1], { ...essay, estimatedMinutes: 210 });
  assert.deepEqual(partBack.handover.doneWork, [{ ...essay, estimatedMinutes: 90 }, thesis]);

  // The thesis goes on in the new week, so the minutes join it there.
  const joined = withWorkBack(begun, thesis, 60);
  assert.deepEqual(joined.tasks, [{ ...next.tasks[0], estimatedMinutes: 1_440 - 60 }]);
  assert.deepEqual(joined.handover.stillToDo, ["thesis"]);
  assert.deepEqual(joined.handover.doneWork, [essay, { ...thesis, estimatedMinutes: 60 }]);
});

test("no more work comes back than the student still expects the task to take", () => {
  const input = week([task("essay", 240, { deadlineAt: at("2027-01-15", "17:00") })]);
  const before = saved(input);
  const { handover } = newWeekAfter({ ...before, tasks: [{ ...before.tasks[0], estimatedMinutes: 90 }] }, NOW);
  assert.deepEqual(handover.doneWork?.map(({ estimatedMinutes }) => estimatedMinutes), [90]);
});

test("the question about work that counts as done comes along until the student closes it", () => {
  const due = (date: string) => ({ deadlineAt: at(date, "17:00") });
  const first = saved(week([
    task("essay", 300, due("2027-01-22")),
    task("reading", 60, due("2027-01-29")),
    task("quiz", 60, due("2026-12-31")),
  ]));
  const [second, third, fourth] = ["2026-12-28", "2027-01-04", "2027-01-11"].map((monday) => Date.parse(at(monday, "10:07")));
  const rows = ({ doneWork = [] }: Handover) => doneWork.map(({ estimatedMinutes, id }) => [id, estimatedMinutes]);
  const { handover, week: next } = newWeekAfter(first, second);
  assert.deepEqual(rows(handover), [["essay", 300], ["reading", 60], ["quiz", 60]]);

  // They have looked at the new week and left its card open, which asks no less than after two weeks away.
  const looked = { ...next, handover };
  const later = newWeekAfter(looked, third).handover;
  assert.deepEqual(rows(later), [["essay", 300], ["reading", 60]]);
  assert.deepEqual(later.doneWork, newWeekAfter(first, third).handover.doneWork);
  // The same when they had planned the week after by then, and when they were away for that one too.
  const { drafts, ...nextWeek } = weekAhead(looked).next;
  assert.deepEqual(drafts, []);
  assert.deepEqual(rows(newWeekAfter({ ...looked, nextWeek }, third).handover), rows(later));
  assert.deepEqual(rows(newWeekAfter({ ...looked, nextWeek }, fourth).handover), rows(later));

  // They did two hours of the essay. The rest was planned in the second week, and counts as done now too.
  const [essay] = handover.doneWork ?? [];
  const back = withWorkBack({ handover, tasks: next.tasks }, essay, 120);
  const corrected = { ...next, ...back, plan: planAt(schedulingInputOf({ ...next, tasks: back.tasks }), next.plan, second) };
  assert.deepEqual(rows(corrected.handover), [["essay", 120], ["reading", 60], ["quiz", 60]]);
  assert.deepEqual(rows(newWeekAfter(corrected, third).handover), [["essay", 300], ["reading", 60]]);
  // The deadline that they have given it since is the one that counts.
  const extended = newWeekAfter({
    ...corrected,
    handover: { ...corrected.handover, doneWork: [{ ...essay, estimatedMinutes: 120, ...due("2026-12-31") }] },
    tasks: corrected.tasks.map((left) => ({ ...left, ...due("2027-02-05") })),
  }, third).handover;
  assert.deepEqual([rows(extended), extended.doneWork?.[0].deadlineAt], [[["essay", 300]], at("2027-02-05", "17:00")]);
  // With the card closed, only the work of the second week is asked for.
  assert.deepEqual(rows(newWeekAfter({ ...corrected, handover: undefined }, third).handover), [["essay", 180]]);

  // A saved week has room for only so much of it, so the oldest goes.
  const full = { ...handover, doneWork: Array.from({ length: 100 }, (_, index) => task(`old ${index}`, 60, due("2027-01-29"))) };
  const lab = task("lab", 60, { earliestStartAt: at("2027-01-04", "08:00"), ...due("2027-01-29") });
  for (const [asked, latest] of [
    [newWeekAfter({ ...first, handover: full }, second), ["essay", "reading", "quiz"]],
    [newWeekAfter({ ...looked, handover: full, nextWeek: planWeek({ ...nextWeek, tasks: [lab] }, third) }, fourth), ["lab"]],
  ] as const) {
    const left = full.doneWork.slice(0, 100 - latest.length);
    assert.deepEqual(asked.handover.doneWork?.map(({ id }) => id), [...latest, ...left.map(({ id }) => id)]);
  }
});

test("work that was not done comes along, although its time had passed", () => {
  const input = week([task("essay", 240, { deadlineAt: at("2027-01-15", "17:00") })]);
  const followed = saved(input);
  assert.deepEqual(newWeekAfter(followed, NOW).handover.done, ["essay"]);

  const [skipped] = followed.plan.blocks;
  const sunday = Date.parse(at(SUNDAY, "20:55"));
  const plan = planAt(input, withBlockEnding(followed.plan, skipped, skipped.startAt), sunday);
  const { handover, week: next } = newWeekAfter({ ...followed, plan }, NOW);
  assert.deepEqual([handover.stillToDo, handover.done], [["essay"], []]);
  assert.deepEqual(next.tasks.map(({ estimatedMinutes }) => estimatedMinutes), [minutesOf([skipped])]);
});

test("work due before the new week's first study hour stays behind", () => {
  // On Sunday night the next week opens at 8 AM on Monday.
  const due = (time: string) => task(`due ${time}`, 60, {
    earliestStartAt: at("2026-12-27", "22:00"),
    deadlineAt: at("2026-12-28", time),
  });
  const { handover, week: next } = newWeekAfter(
    saved(week([due("07:30"), due("08:00"), due("09:30")])),
    Date.parse(at(SUNDAY, "21:10")),
  );
  assert.equal(next.settings.horizonStartAt, at("2026-12-28", "08:00"));
  assert.deepEqual(next.tasks.map((left) => left.id), ["due 09:30"]);
  assert.deepEqual(handover.tooLate, ["due 07:30", "due 08:00"]);
});

test("a task with its deadline before its start stays behind instead of keeping the week closed", () => {
  const before = saved(week([task("essay", 60)]));
  const mixedUp = task("mixed up", 60, {
    earliestStartAt: at("2027-01-06", "12:00"),
    deadlineAt: at("2027-01-05", "17:00"),
  });
  const { handover, week: next } = newWeekAfter({ ...before, tasks: [...before.tasks, mixedUp] }, NOW);
  assert.deepEqual(next.tasks, []);
  assert.deepEqual(handover.tooLate, ["mixed up"]);
});

test("imported drafts come along until their deadline", () => {
  const source = { kind: "mock-canvas", label: "Canvas" } as const;
  const draft = (id: string, deadlineAt?: string) =>
    ({ id, title: id, deadlineAt, source, confirmationState: "estimate-needed" }) as const;
  const drafts = [draft("quiz", at(FRIDAY, "17:00")), draft("project", at("2027-01-08", "17:00")), draft("someday")];
  const { handover, week: next } = newWeekAfter(saved(week([]), { drafts }), NOW);
  assert.deepEqual(next.drafts, [drafts[1], drafts[2]]);
  assert.deepEqual(handover.tooLate, ["quiz"]);
});

test("what the student has decided about their calendar comes along", () => {
  const calendarDecisions = [`${at("2027-01-01", "12:00")} survey`];
  assert.deepEqual(newWeekAfter(saved(week([]), { calendarDecisions }), NOW).week.calendarDecisions, calendarDecisions);
  assert.equal("calendarDecisions" in newWeekAfter(saved(week([])), NOW).week, false);
});

test("the new week keeps the student's settings and is planned from now on", () => {
  const input = week([task("essay", 300), task("thesis", 100 * 60, { deadlineAt: at("2027-01-15", "17:00") })]);
  const settings = { ...input.settings, workRhythm: "early-bird" as const, capacityReservePercent: 25 };
  const before = saved({ ...input, settings }, { planSource: "claude" });
  const { week: next } = newWeekAfter({ ...before, acceptedPlan: before.plan }, NOW);
  assert.ok(isWeeklyPlannerSnapshot(next));
  assert.deepEqual(next.settings, {
    ...settings,
    horizonStartAt: at("2026-12-28", "08:00"),
    horizonEndAt: at("2027-01-03", "21:00"),
  });
  const plannerWeek = weekOf(next.settings);
  assert.deepEqual(next.plan, planAt({
    fixedEvents: withRoutines([], {}, plannerWeek),
    tasks: next.tasks,
    availability: studyHours(plannerWeek, next.settings.workRhythm),
    settings: next.settings,
  }, null, NOW));
  assert.ok(next.plan.blocks.length > 0);
  assert.ok(next.plan.blocks.every((block) => Date.parse(block.startAt) >= NOW));
  assert.deepEqual([next.acceptedPlan, next.planSource], [null, "deterministic"]);
});

test("any week can be followed by a new one, and no work is lost or done twice", () => {
  const categories = ["class", "work", "exam", "meeting", "personal", "travel"] as const;
  const outcomes = { stillToDo: 0, done: 0, tooLate: 0, repeated: 0, oneOff: 0 };
  for (let seed = 1; seed <= 60; seed += 1) {
    const random = seeded(seed);
    const input = generatedWeek(seed);
    const before = saved({
      ...input,
      fixedEvents: input.fixedEvents.map((fixedEvent) =>
        kind(categories[Math.floor(random() * categories.length)], fixedEvent)),
      // Some tasks end, and some only begin, up to three weeks after the week.
      tasks: input.tasks.map((generated): FlexibleTask => {
        if (random() < 0.4) return generated;
        const deadline = Date.parse(input.settings.horizonEndAt) + (1 + random() * 20) * DAY;
        const start = random() < 0.5 ? Date.parse(generated.earliestStartAt) : deadline - DAY;
        return {
          ...generated,
          earliestStartAt: new Date(start).toISOString(),
          deadlineAt: new Date(deadline).toISOString(),
        };
      }),
    });
    // Most students are back within weeks, and some after months.
    const now = Date.parse(before.settings.horizonEndAt) + Math.floor(random() * (seed % 4 ? 14 : 180) * DAY);
    const { handover, week: next } = newWeekAfter(before, now);
    const label = `seed ${seed} at ${new Date(now).toISOString()}`;

    assert.equal(weekIsOver(next.settings, now), false, label);
    const firstStart = Math.max(roundUpToSlot(now), Date.parse(next.settings.horizonStartAt));
    assert.ok(firstStart - now < 12 * 3_600_000, label);
    for (const old of before.tasks) {
      const planned = minutesOf(before.plan.blocks.filter((block) => block.taskId === old.id));
      const kept = next.tasks.find((candidate) => candidate.id === old.id);
      const isDue = Date.parse(old.deadlineAt) > firstStart;
      const left = old.estimatedMinutes - planned;
      assert.equal(kept?.estimatedMinutes ?? 0, isDue ? left : 0, `${label}: ${old.id}`);
      assert.deepEqual(
        [handover.stillToDo, handover.done, handover.tooLate].map((titles) => titles.includes(old.title)),
        [isDue && left > 0, isDue && left === 0, !isDue && left > 0],
        `${label}: ${old.id}`,
      );
      // A student who did none of it gets all of it back.
      const done = handover.doneWork?.find((candidate) => candidate.id === old.id);
      assert.equal(done?.estimatedMinutes ?? 0, isDue ? planned : 0, `${label}: ${old.id}`);
      if (!done) continue;
      const back = withWorkBack({ handover, tasks: next.tasks }, done, 0);
      assert.equal(back.tasks.find(({ id }) => id === old.id)?.estimatedMinutes, old.estimatedMinutes, label);
      assert.doesNotThrow(() => planAt(schedulingInputOf({ ...next, tasks: back.tasks }), next.plan, now), label);
    }
    const local = (events: FixedEvent[], { settings }: WeeklyPlannerSnapshot) => asLocalTimes(events, weekOf(settings));
    assert.deepEqual(
      local(next.coreFixedEvents, next),
      local(before.coreFixedEvents.filter(({ category }) => category === "class" || category === "work"), before),
      label,
    );
    for (const outcome of Object.keys(outcomes) as Array<keyof typeof outcomes>) {
      outcomes[outcome] += handover[outcome].length;
    }
  }
  for (const [outcome, count] of Object.entries(outcomes)) assert.ok(count > 10, `${outcome}: ${count}`);
});
