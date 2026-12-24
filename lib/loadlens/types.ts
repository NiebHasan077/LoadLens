export type Priority = "must" | "should" | "could";
export type FeasibilityState = "feasible" | "at-risk" | "infeasible";
export type LocationKind = "campus" | "home" | "off-campus" | "online";
export type WorkRhythm = "early-bird" | "flexible" | "night-owl";

export type SourceReference = {
  kind: "mock-university" | "mock-canvas" | "calendar" | "syllabus" | "manual";
  /** The item's id in the calendar it came from. */
  externalId?: string;
  /** When it took place or was due in that calendar at the import, as an ISO 8601 interval or time. */
  externalTime?: string;
  label: string;
  importedAt?: string;
};

export type FixedEvent = {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  location?: LocationKind;
  category:
    | "class"
    | "work"
    | "exam"
    | "meeting"
    | "personal"
    | "travel";
  source: SourceReference;
};

export type FlexibleTask = {
  id: string;
  title: string;
  earliestStartAt: string;
  deadlineAt: string;
  estimatedMinutes: number;
  priority: Priority;
  splitting:
    | { allowed: false }
    | { allowed: true; minimumBlockMinutes: number };
  preferredLocation?: LocationKind;
  source: SourceReference;
  estimateConfirmed: boolean;
};

export type ImportedTaskDraft = {
  id: string;
  title: string;
  deadlineAt?: string;
  source: SourceReference;
  confirmationState: "estimate-needed" | "ready-for-confirmation";
};

export type AvailabilityWindow = {
  id: string;
  startAt: string;
  endAt: string;
  preference: "allowed" | "preferred";
};

export type PlanningSettings = {
  timezone: string;
  horizonStartAt: string;
  horizonEndAt: string;
  capacityReservePercent: number;
  defaultTravelBufferMinutes: number;
  workRhythm: WorkRhythm;
};

export type ScheduledTaskBlock = {
  id: string;
  taskId: string;
  startAt: string;
  endAt: string;
};

export type UnscheduledReason =
  | "no-capacity-before-deadline"
  | "no-contiguous-block"
  | "hard-constraint-conflict";

export type UnscheduledWork = {
  taskId: string;
  remainingMinutes: number;
  reason: UnscheduledReason;
};

export type PlanIssueCode =
  | "fixed-event-overlap"
  | "must-work-unscheduled"
  | "should-work-unscheduled"
  | "capacity-reserve-consumed"
  | "soft-preference-violated";

export type PlanIssue = {
  code: PlanIssueCode;
  severity: "info" | "warning" | "error";
  relatedIds: string[];
  minutes?: number;
};

export type PlanMetrics = {
  availableMinutes: number;
  reservedMinutes: number;
  scheduledMinutes: number;
  unscheduledMustMinutes: number;
  unscheduledShouldMinutes: number;
  unscheduledCouldMinutes: number;
  softPreferenceViolations: number;
  peakDailyFlexibleMinutes: number;
  dailyFlexibleLoadSpreadMinutes: number;
  dailyFlexibleAverageMinutes: number;
  activeFlexibleDays: number;
  workRhythmViolations: number;
};

export type Plan = {
  id: string;
  status: "proposed" | "accepted";
  generatedAt: string;
  inputFingerprint: string;
  blocks: ScheduledTaskBlock[];
  unscheduled: UnscheduledWork[];
  feasibility: FeasibilityState;
  metrics: PlanMetrics;
  issues: PlanIssue[];
};

export type SchedulingInput = {
  fixedEvents: FixedEvent[];
  tasks: FlexibleTask[];
  availability: AvailabilityWindow[];
  settings: PlanningSettings;
};
