import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  PlanningSettings,
  SourceReference,
} from "./types.ts";

export const DEMO_DATES = [
  "2026-09-14",
  "2026-09-15",
  "2026-09-16",
  "2026-09-17",
  "2026-09-18",
  "2026-09-19",
  "2026-09-20",
] as const;

const UNIVERSITY_SOURCE = {
  kind: "mock-university" as const,
  label: "Sample university schedule",
  importedAt: "2026-09-13T18:00:00-05:00",
};

const CANVAS_SOURCE = {
  kind: "mock-canvas" as const,
  label: "Sample Canvas feed",
  importedAt: "2026-09-13T18:02:00-05:00",
};

const MANUAL_SOURCE = {
  kind: "manual" as const,
  label: "Student entered",
};

const ROUTINE_SOURCE = {
  kind: "manual" as const,
  label: "Routine template",
};

function at(date: string, time: string) {
  return `${date}T${time}:00-05:00`;
}

function event(
  id: string,
  title: string,
  date: string,
  start: string,
  end: string,
  category: FixedEvent["category"],
  source: SourceReference = UNIVERSITY_SOURCE,
  location?: FixedEvent["location"],
): FixedEvent {
  return {
    id,
    title,
    startAt: at(date, start),
    endAt: at(date, end),
    location:
      location ??
      (category === "class" || category === "work" || category === "exam"
        ? "campus"
        : "home"),
    category,
    source,
  };
}

const CAMPUS_OPEN_DATES = DEMO_DATES.slice(0, 5);
const COMMUTE_MINUTES = 30;
const CAMPUS_SESSION_GAP_MINUTES = 120;
const LUNCH_DURATION_MINUTES = 30;
const LUNCH_WINDOW_START = "11:30";
const LUNCH_WINDOW_END = "14:00";
const LUNCH_PREFERRED_START = "12:15";

function fixedEventFromMs({
  id,
  title,
  start,
  end,
  category,
  location,
}: {
  id: string;
  title: string;
  start: number;
  end: number;
  category: FixedEvent["category"];
  location: FixedEvent["location"];
}): FixedEvent {
  return {
    id,
    title,
    startAt: new Date(start).toISOString(),
    endAt: new Date(end).toISOString(),
    category,
    location,
    source: ROUTINE_SOURCE,
  };
}

function overlaps(startA: number, endA: number, startB: number, endB: number) {
  return startA < endB && startB < endA;
}

function campusSessions(events: FixedEvent[], date: string) {
  const commitments = events
    .filter(
      (candidate) =>
        candidate.location === "campus" && candidate.startAt.startsWith(date),
    )
    .map((candidate) => ({
      start: Date.parse(candidate.startAt),
      end: Date.parse(candidate.endAt),
    }))
    .sort((left, right) => left.start - right.start);
  const sessions: Array<{ start: number; end: number }> = [];

  commitments.forEach((commitment) => {
    const current = sessions.at(-1);
    if (
      !current ||
      commitment.start - current.end >= CAMPUS_SESSION_GAP_MINUTES * 60_000
    ) {
      sessions.push({ ...commitment });
      return;
    }
    current.end = Math.max(current.end, commitment.end);
  });
  return sessions;
}

function deriveCommutes(events: FixedEvent[], date: string) {
  return campusSessions(events, date).flatMap((session, index) => [
    fixedEventFromMs({
      id: `routine-commute-in-${date}-${index + 1}`,
      title: "Commute to campus",
      start: session.start - COMMUTE_MINUTES * 60_000,
      end: session.start,
      category: "travel",
      location: "off-campus",
    }),
    fixedEventFromMs({
      id: `routine-commute-out-${date}-${index + 1}`,
      title: "Commute home",
      start: session.end,
      end: session.end + COMMUTE_MINUTES * 60_000,
      category: "travel",
      location: "off-campus",
    }),
  ]);
}

function deriveLunch(events: FixedEvent[], commutes: FixedEvent[], date: string) {
  const windowStart = Date.parse(at(date, LUNCH_WINDOW_START));
  const windowEnd = Date.parse(at(date, LUNCH_WINDOW_END));
  const preferredStart = Date.parse(at(date, LUNCH_PREFERRED_START));
  const duration = LUNCH_DURATION_MINUTES * 60_000;
  const occupied = [...events, ...commutes].filter((candidate) =>
    candidate.startAt.startsWith(date),
  );
  const candidates: number[] = [];

  for (let start = windowStart; start + duration <= windowEnd; start += 15 * 60_000) {
    const end = start + duration;
    if (
      occupied.every(
        (candidate) =>
          !overlaps(start, end, Date.parse(candidate.startAt), Date.parse(candidate.endAt)),
      )
    ) {
      candidates.push(start);
    }
  }
  candidates.sort(
    (left, right) =>
      Math.abs(left - preferredStart) - Math.abs(right - preferredStart) || left - right,
  );
  const start = candidates[0] ?? preferredStart;
  return [
    fixedEventFromMs({
      id: `routine-lunch-${date}`,
      title: "Lunch",
      start,
      end: start + duration,
      category: "personal",
      location: "campus",
    }),
  ];
}

export type RoutineExceptions = Record<string, FixedEvent | null>;

export function isRoutineEvent(candidate: FixedEvent) {
  return candidate.id.startsWith("routine-");
}

export function deriveDemoFixedEvents(
  coreEvents: FixedEvent[],
  exceptions: RoutineExceptions = {},
) {
  const weekdayRoutines = CAMPUS_OPEN_DATES.flatMap((date) => {
    const commutes = deriveCommutes(coreEvents, date);
    return [...commutes, ...deriveLunch(coreEvents, commutes, date)];
  });
  const dinners = DEMO_DATES.map((date) =>
    event(
      `routine-dinner-${date}`,
      "Dinner",
      date,
      "18:30",
      "19:00",
      "personal",
      ROUTINE_SOURCE,
      "home",
    ),
  );
  const routines = [...weekdayRoutines, ...dinners].flatMap((routine) => {
    if (!Object.prototype.hasOwnProperty.call(exceptions, routine.id)) {
      return [routine];
    }
    const exception = exceptions[routine.id];
    return exception ? [exception] : [];
  });
  return [...coreEvents, ...routines];
}

export const demoCoreFixedEvents: FixedEvent[] = [
  event("ds-mon", "Data Structures", DEMO_DATES[0], "09:00", "10:15", "class"),
  event("algo-mon", "Algorithms", DEMO_DATES[0], "11:00", "12:15", "class"),
  event("ta-mon", "TA office hours", DEMO_DATES[0], "14:00", "16:00", "work", MANUAL_SOURCE),

  event("db-tue", "Database Systems", DEMO_DATES[1], "09:30", "10:45", "class"),
  event("hci-tue", "Human–Computer Interaction", DEMO_DATES[1], "13:00", "14:15", "class"),
  event("study-group", "Project team meeting", DEMO_DATES[1], "17:00", "18:00", "meeting", MANUAL_SOURCE, "campus"),

  event("ds-wed", "Data Structures", DEMO_DATES[2], "09:00", "10:15", "class"),
  event("algo-wed", "Algorithms", DEMO_DATES[2], "11:00", "12:15", "class"),
  event("ta-wed", "TA office hours", DEMO_DATES[2], "14:00", "16:00", "work", MANUAL_SOURCE),

  event("db-exam", "Database Systems exam", DEMO_DATES[3], "09:30", "10:45", "exam"),
  event("hci-thu", "Human–Computer Interaction", DEMO_DATES[3], "13:00", "14:15", "class"),

  event("algo-fri", "Algorithms", DEMO_DATES[4], "11:00", "12:15", "class"),
  event("lab-fri", "Research lab meeting", DEMO_DATES[4], "14:00", "15:30", "meeting", MANUAL_SOURCE, "campus"),

  event("volunteer-sat", "Community volunteering", DEMO_DATES[5], "10:00", "12:00", "personal", MANUAL_SOURCE, "off-campus"),
];

export const demoFixedEvents = deriveDemoFixedEvents(demoCoreFixedEvents);

export const demoTasks: FlexibleTask[] = [
  {
    id: "algo-problem-set",
    title: "Algorithms problem set",
    earliestStartAt: at(DEMO_DATES[0], "08:00"),
    deadlineAt: at(DEMO_DATES[1], "22:00"),
    estimatedMinutes: 300,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 60 },
    preferredLocation: "home",
    source: CANVAS_SOURCE,
    estimateConfirmed: true,
  },
  {
    id: "db-exam-study",
    title: "Study for Database Systems exam",
    earliestStartAt: at(DEMO_DATES[0], "08:00"),
    deadlineAt: at(DEMO_DATES[3], "09:30"),
    estimatedMinutes: 360,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 90 },
    preferredLocation: "home",
    source: MANUAL_SOURCE,
    estimateConfirmed: true,
  },
  {
    id: "ta-grading",
    title: "Grade weekly lab submissions",
    earliestStartAt: at(DEMO_DATES[2], "08:00"),
    deadlineAt: at(DEMO_DATES[4], "17:00"),
    estimatedMinutes: 240,
    priority: "must",
    splitting: { allowed: true, minimumBlockMinutes: 60 },
    preferredLocation: "home",
    source: MANUAL_SOURCE,
    estimateConfirmed: true,
  },
  {
    id: "groceries",
    title: "Groceries",
    earliestStartAt: at(DEMO_DATES[1], "15:00"),
    deadlineAt: at(DEMO_DATES[5], "18:00"),
    estimatedMinutes: 90,
    priority: "should",
    splitting: { allowed: false },
    preferredLocation: "off-campus",
    source: MANUAL_SOURCE,
    estimateConfirmed: true,
  },
  {
    id: "portfolio",
    title: "Update project portfolio",
    earliestStartAt: at(DEMO_DATES[4], "16:00"),
    deadlineAt: at(DEMO_DATES[6], "20:00"),
    estimatedMinutes: 120,
    priority: "could",
    splitting: { allowed: true, minimumBlockMinutes: 60 },
    preferredLocation: "home",
    source: MANUAL_SOURCE,
    estimateConfirmed: true,
  },
];

export const demoCanvasDrafts: ImportedTaskDraft[] = [
  {
    id: "canvas-hci-analysis",
    title: "HCI interface analysis",
    deadlineAt: at(DEMO_DATES[2], "09:00"),
    source: { ...CANVAS_SOURCE, externalId: "assignment-4821" },
    confirmationState: "estimate-needed",
  },
];

export const demoAvailability: AvailabilityWindow[] = DEMO_DATES.flatMap(
  (date, index) => {
    const weekend = index > 4;
    return [
      {
        id: `allowed-${date}`,
        startAt: at(date, weekend ? "09:00" : "08:00"),
        endAt: at(date, weekend ? "21:00" : "22:00"),
        preference: "allowed" as const,
      },
      {
        id: `preferred-${date}`,
        startAt: at(date, "09:00"),
        endAt: at(date, "20:00"),
        preference: "preferred" as const,
      },
    ];
  },
);

export const demoSettings: PlanningSettings = {
  timezone: "America/Chicago",
  horizonStartAt: at(DEMO_DATES[0], "08:00"),
  horizonEndAt: at(DEMO_DATES[6], "21:00"),
  capacityReservePercent: 20,
  defaultTravelBufferMinutes: 30,
  workRhythm: "flexible",
};

export function createDemoScenario() {
  return {
    coreFixedEvents: structuredClone(demoCoreFixedEvents),
    fixedEvents: structuredClone(demoFixedEvents),
    tasks: structuredClone(demoTasks),
    drafts: structuredClone(demoCanvasDrafts),
    availability: structuredClone(demoAvailability),
    settings: structuredClone(demoSettings),
  };
}
