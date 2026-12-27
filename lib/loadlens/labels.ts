import type { WeeklyEffort } from "./course-planner.ts";
import type { FeasibilityState, FixedEvent, LocationKind, Priority } from "./types.ts";
import type { Verdict } from "./verdict.ts";

// What a student reads for a value that LoadLens stores. The forms offer each
// list in this order, and the planners and the Coach use the same words.

export const FEASIBILITY_LABELS: Record<FeasibilityState, string> = {
  feasible: "Feasible",
  "at-risk": "At risk",
  infeasible: "Needs a change",
};

export const VERDICT_LABELS: Record<Verdict, string> = {
  ...FEASIBILITY_LABELS,
  "feasible-so-far": "Feasible so far",
  "not-known-yet": "Not known yet",
};

export const PRIORITY_LABELS: Record<Priority, string> = {
  must: "Must do",
  should: "Should do",
  could: "Could do",
};

export const LOCATION_LABELS: Record<LocationKind, string> = {
  campus: "Campus",
  home: "Home",
  "off-campus": "Off campus",
  online: "Online",
};

export const EVENT_TYPE_LABELS: Record<FixedEvent["category"], string> = {
  class: "Class",
  work: "Work",
  exam: "Exam",
  meeting: "Meeting",
  personal: "Personal",
  travel: "Travel",
};

export const EFFORT_LABELS: Record<WeeklyEffort, string> = {
  light: "Light",
  moderate: "Moderate",
  high: "High",
};
