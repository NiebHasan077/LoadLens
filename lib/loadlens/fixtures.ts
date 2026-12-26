import { studyHours, type PlannerWeek } from "./planner-week.ts";
import { withRoutines } from "./routines.ts";
import type {
  AvailabilityWindow,
  FixedEvent,
  FlexibleTask,
  ImportedTaskDraft,
  PlanningSettings,
  SourceReference,
} from "./types.ts";
import { weekDates, zonedIso } from "./zoned-time.ts";

// The sample week, September 14 to 20, 2026, in Chicago.
const DEMO_WEEK: PlannerWeek = {
  dates: weekDates("2026-09-14"),
  timeZone: "America/Chicago",
};
const DEMO_DATES = DEMO_WEEK.dates;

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

function at(date: string, time: string) {
  return zonedIso(date, time, DEMO_WEEK.timeZone);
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

export const demoFixedEvents = withRoutines(demoCoreFixedEvents, {}, DEMO_WEEK);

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

export const demoAvailability: AvailabilityWindow[] = studyHours(DEMO_WEEK);

export const demoSettings: PlanningSettings = {
  timezone: DEMO_WEEK.timeZone,
  horizonStartAt: at(DEMO_DATES[0], "08:00"),
  horizonEndAt: at(DEMO_DATES[6], "21:00"),
  capacityReservePercent: 20,
  defaultTravelBufferMinutes: 30,
  workRhythm: "flexible",
};

/** Whether a week is the demo week, by its fixed dates. */
export function isDemoWeek(settings: Pick<PlanningSettings, "horizonStartAt">) {
  return Date.parse(settings.horizonStartAt) === Date.parse(demoSettings.horizonStartAt);
}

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
