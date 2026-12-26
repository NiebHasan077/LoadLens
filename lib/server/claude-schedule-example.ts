import type { ClaudePlanningContext } from "../loadlens/planning-context.ts";

// The worked example in the schedule prompt: two days, of which the student
// wants the second one light. The local plan has two hours on each, so only a
// busier Monday can meet the wish. `tests/schedule-example.test.ts` holds the
// input against what LoadLens really sends and the answer against its checks.

const DAYTIME_STARTS = [
  "2026-09-14T09:00:00-05:00",
  "2026-09-14T11:00:00-05:00",
  "2026-09-14T14:00:00-05:00",
  "2026-09-14T16:00:00-05:00",
  "2026-09-15T10:00:00-05:00",
  "2026-09-15T13:00:00-05:00",
];
const ALL_STARTS = [...DAYTIME_STARTS, "2026-09-15T20:00:00-05:00"];
const STARTS_BEFORE_THE_QUIZ_IS_DUE = DAYTIME_STARTS.slice(0, 5);

export const EXAMPLE_CONTEXT: ClaudePlanningContext = {
  timezone: "America/Chicago",
  horizonStartAt: "2026-09-14T08:00:00-05:00",
  horizonEndAt: "2026-09-15T22:00:00-05:00",
  capacityReservePercent: 20,
  maximumReserveUseMinutes: 0,
  workRhythm: "flexible",
  loadBalance: {
    eligibleDates: ["2026-09-14", "2026-09-15"],
    startedMinutes: [],
    targetAverageMinutes: 120,
    maximumPeakMinutes: 120,
    maximumSpreadMinutes: 0,
  },
  dailyLimits: [
    { date: "2026-09-14", preferredFlexibleLimitMinutes: 180, absoluteFlexibleLimitMinutes: 240 },
    { date: "2026-09-15", preferredFlexibleLimitMinutes: 135, absoluteFlexibleLimitMinutes: 180 },
  ],
  wishes: {
    inWords: "Tuesday is my birthday, so please keep it light. The quiz in the afternoon, and nothing boring!",
    days: [
      { name: "Monday", date: "2026-09-14" },
      { name: "Tuesday", date: "2026-09-15" },
    ],
    lightDayMinutes: 60,
    maximumPeakMinutes: 240,
  },
  previousPlanBlocks: [],
  freeWindows: [
    { id: "free-1", startAt: "2026-09-14T09:00:00-05:00", endAt: "2026-09-14T10:00:00-05:00", preferred: true },
    { id: "free-2", startAt: "2026-09-14T11:00:00-05:00", endAt: "2026-09-14T12:00:00-05:00", preferred: true },
    { id: "free-3", startAt: "2026-09-14T14:00:00-05:00", endAt: "2026-09-14T15:00:00-05:00", preferred: true },
    { id: "free-4", startAt: "2026-09-14T16:00:00-05:00", endAt: "2026-09-14T17:00:00-05:00", preferred: true },
    { id: "free-5", startAt: "2026-09-15T10:00:00-05:00", endAt: "2026-09-15T11:00:00-05:00", preferred: true },
    { id: "free-6", startAt: "2026-09-15T13:00:00-05:00", endAt: "2026-09-15T14:00:00-05:00", preferred: true },
    { id: "free-7", startAt: "2026-09-15T20:00:00-05:00", endAt: "2026-09-15T21:00:00-05:00", preferred: false },
  ],
  tasks: [
    {
      id: "example-essay",
      title: "Draft essay",
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadlineAt: "2026-09-15T21:00:00-05:00",
      priority: "must",
      targetScheduledMinutes: 120,
      splittingAllowed: true,
      minimumBlockMinutes: 60,
      maximumBlockMinutes: 120,
      requiredBlocks: ["example-essay-block-1", "example-essay-block-2"].map((id) => ({
        id,
        durationMinutes: 60,
        candidateStartAts: ALL_STARTS,
        preferredCandidateStartAts: DAYTIME_STARTS,
        workRhythmCandidateStartAts: ALL_STARTS,
      })),
    },
    {
      id: "example-quiz",
      title: "Complete quiz",
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadlineAt: "2026-09-15T12:00:00-05:00",
      priority: "must",
      targetScheduledMinutes: 60,
      splittingAllowed: false,
      minimumBlockMinutes: 60,
      maximumBlockMinutes: 60,
      requiredBlocks: [{
        id: "example-quiz-block-1",
        durationMinutes: 60,
        candidateStartAts: STARTS_BEFORE_THE_QUIZ_IS_DUE,
        preferredCandidateStartAts: STARTS_BEFORE_THE_QUIZ_IS_DUE,
        workRhythmCandidateStartAts: STARTS_BEFORE_THE_QUIZ_IS_DUE,
      }],
    },
    {
      id: "example-reading",
      title: "Read chapter 3",
      earliestStartAt: "2026-09-14T08:00:00-05:00",
      deadlineAt: "2026-09-15T21:00:00-05:00",
      priority: "should",
      targetScheduledMinutes: 60,
      splittingAllowed: false,
      minimumBlockMinutes: 60,
      maximumBlockMinutes: 60,
      requiredBlocks: [{
        id: "example-reading-block-1",
        durationMinutes: 60,
        candidateStartAts: ALL_STARTS,
        preferredCandidateStartAts: DAYTIME_STARTS,
        workRhythmCandidateStartAts: ALL_STARTS,
      }],
    },
  ],
};

export const EXAMPLE_ANSWER = {
  wishes: [
    {
      words: "Tuesday is my birthday, so please keep it light",
      kind: "light-day",
      dates: ["2026-09-15"],
      time: null,
      taskId: null,
      partOfDay: null,
    },
    {
      words: "The quiz in the afternoon",
      kind: "task-time",
      dates: null,
      time: null,
      taskId: "example-quiz",
      partOfDay: "afternoon",
    },
    { words: "nothing boring", kind: "other", dates: null, time: null, taskId: null, partOfDay: null },
  ],
  placements: [
    { blockId: "example-essay-block-1", startAt: "2026-09-14T09:00:00-05:00" },
    { blockId: "example-essay-block-2", startAt: "2026-09-14T11:00:00-05:00" },
    { blockId: "example-quiz-block-1", startAt: "2026-09-14T14:00:00-05:00" },
    { blockId: "example-reading-block-1", startAt: "2026-09-15T10:00:00-05:00" },
  ],
};
