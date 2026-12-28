import { formatDayAndTime, formatDuration, meetingTimes } from "./calendar-display.ts";
import {
  isCancellation,
  type CourseCoachAction,
  type ValidatedCoachAction,
  type WeeklyCoachAction,
} from "./coach-actions.ts";
import type { CoachFact } from "./coach-context.ts";
import type { CoachImpactMetric } from "./coach-contracts.ts";
import {
  EFFORT_LABELS,
  EVENT_TYPE_LABELS,
  LOCATION_LABELS,
  PRIORITY_LABELS,
  VERDICT_LABELS,
} from "./labels.ts";
import { repeatsWeekly } from "./new-week.ts";
import { isRoutineEvent } from "./routines.ts";
import type { PlanIssueCode } from "./types.ts";
import type { Verdict } from "./verdict.ts";

// What a student reads in the Coach's drawer: the facts under an answer and the
// card of a change. The model reads the facts as `coach-context.ts` names them.

type Value = CoachFact["value"];

type Field = { label: string; value: string };

/** A row below an answer. Its value can have several lines. */
export type FactInWords = Field & { id: string };

export type EffectInWords = { id: string; label: string; before: string; after: string };

/** The fields of an item before and after a change. */
export type ChangeInWords = { before: Field[]; after: Field[] };

const listed = new Intl.ListFormat("en-US");

function inWords(value: Value) {
  if (!Array.isArray(value)) return String(value);
  return value.length > 0 ? listed.format(value.map(String)) : "None";
}

function lengthInWords(value: Value) {
  return typeof value === "number" ? formatDuration(value) : inWords(value);
}

const ISSUE_WORDS: Record<PlanIssueCode, string> = {
  "fixed-event-overlap": "events overlap",
  "must-work-unscheduled": "must-do work is unscheduled",
  "should-work-unscheduled": "should-do work is unscheduled",
  "capacity-reserve-consumed": "the protected reserve is in use",
  "soft-preference-violated": "work is outside the preferred hours",
};

/** Each kind of issue once, however many events overlap. */
function issuesInWords(value: Value) {
  const words = inWords([...new Set(value as PlanIssueCode[])].map((code) => ISSUE_WORDS[code]));
  return words[0].toUpperCase() + words.slice(1);
}

/** One line for each entry, and `none` for a list without any. */
function linesInWords(value: Value, none = "None") {
  return (value as string[]).join("\n") || none;
}

/** The planner's name for a fact or an effect, and how to write its value, where they are not good as they are. */
const WORDS: Record<string, { label?: string; write?: (value: Value) => string }> = {
  "weekly.feasibility": {
    label: "Weekly feasibility",
    write: (value) => VERDICT_LABELS[value as Verdict],
  },
  "weekly.waiting-count": {
    label: "Waiting for your estimate",
    write: (value) => `${value} ${value === 1 ? "deadline" : "deadlines"}`,
  },
  "weekly.breathing-room": { label: "Weekly breathing room", write: lengthInWords },
  "weekly.balance-gap": { label: "Workload balance gap", write: lengthInWords },
  "weekly.peak-load": { label: "Most flexible work on one day", write: lengthInWords },
  "weekly.busiest-day": { label: "Busiest day" },
  "weekly.busiest-day-minutes": { label: "Planned on the busiest day", write: lengthInWords },
  "weekly.next-deadline": { label: "Next deadline", write: linesInWords },
  "weekly.deadlines": { write: linesInWords },
  "weekly.later-deadlines": { write: linesInWords },
  "weekly.conflict-count": { label: "Overlaps between events" },
  "weekly.scheduled-minutes": { label: "Flexible work placed", write: lengthInWords },
  "weekly.work-ahead": { label: "Flexible work still ahead", write: lengthInWords },
  "weekly.unscheduled-must": { label: "Must-do unscheduled", write: lengthInWords },
  "weekly.unscheduled-should": { label: "Should-do unscheduled", write: lengthInWords },
  "weekly.unscheduled-could": { label: "Could-do unscheduled", write: lengthInWords },
  "weekly.can-wait": { label: "Can wait until the week after", write: lengthInWords },
  "weekly.issue-codes": { label: "Planning issues", write: issuesInWords },
  "courses.busiest-day-minutes": { label: "Planned on the busiest day", write: lengthInWords },
};

/** What the lists of a day say when they are empty, by the end of their ID. */
const EMPTY_DAY: Record<string, string> = { list: "Nothing planned", free: "No time left" };

export function factInWords({ id, label, value }: CoachFact): FactInWords {
  const words = WORDS[id];
  const none = EMPTY_DAY[id.slice(id.lastIndexOf("-") + 1)];
  const write = words?.write ?? (none ? () => linesInWords(value, none) : inWords);
  return { id, label: words?.label ?? label, value: write(value) };
}

/** The effects of a change that a card names: the first, which is the verdict, and those that differ. */
export function effectsInWords(metrics: readonly CoachImpactMetric[]): EffectInWords[] {
  return metrics
    .map(({ after, before, id, label: name }) => {
      const { label, value } = factInWords({ id, label: name, value: before });
      return { id, label, before: value, after: factInWords({ id, label: name, value: after }).value };
    })
    .filter(({ after, before }, index) => index === 0 || after !== before);
}

/**
 * Both sides of a change. Of an item that is there before and after it, they hold
 * the fields that differ, and when none does there is nothing to show.
 */
function sides<Item>(
  before: Item | null,
  after: Item | null,
  fieldsOf: (item: Item) => Field[],
  { whenNew = "Not on the calendar", whenGone = "Deleted" } = {},
): ChangeInWords | null {
  if (!before || !after) {
    return {
      before: before ? fieldsOf(before) : [{ label: "Status", value: whenNew }],
      after: after ? fieldsOf(after) : [{ label: "Status", value: whenGone }],
    };
  }
  const [old, changed] = [fieldsOf(before), fieldsOf(after)];
  const differs = (_: Field, index: number) => old[index].value !== changed[index].value;
  if (!old.some(differs)) return null;
  return {
    before: old.filter(differs),
    after: [...changed.filter(differs), { label: "Everything else", value: "Stays as it is" }],
  };
}

/** What becomes of an event that leaves the week. One of every week, such as a class or a meal, can do so for good. */
function goneInWords(action: Extract<WeeklyCoachAction, { itemKind: "fixed-event" }>) {
  if (isCancellation(action)) return "Canceled this time, back the week after";
  const { before } = action;
  return before && (repeatsWeekly(before) || isRoutineEvent(before)) ? "Deleted for good" : "Deleted";
}

/** What a change does to an event or a task, or null when it does nothing. Times are in the week's zone. */
export function weeklyChangeInWords(action: WeeklyCoachAction, timeZone: string, now: number) {
  const when = (instant: string) => formatDayAndTime(instant, timeZone, now);
  if (action.itemKind === "fixed-event") {
    return sides(action.before, action.after, ({ category, endAt, location, startAt, title }) => [
      { label: "Name", value: title },
      { label: "Starts", value: when(startAt) },
      { label: "Ends", value: when(endAt) },
      { label: "Event type", value: EVENT_TYPE_LABELS[category] },
      { label: "Location", value: location ? LOCATION_LABELS[location] : "Not set" },
    ], { whenGone: goneInWords(action) });
  }
  return sides(action.before, action.after, (task) => [
    { label: "Name", value: task.title },
    { label: "Earliest start", value: when(task.earliestStartAt) },
    { label: "Deadline", value: when(task.deadlineAt) },
    { label: "Duration", value: formatDuration(task.estimatedMinutes) },
    { label: "Priority", value: PRIORITY_LABELS[task.priority] },
    {
      label: "Can be split",
      value: task.splitting.allowed
        ? `Yes, into blocks of at least ${formatDuration(task.splitting.minimumBlockMinutes)}`
        : "No",
    },
    {
      label: "Preferred location",
      value: task.preferredLocation ? LOCATION_LABELS[task.preferredLocation] : "No preference",
    },
  ], action.waiting && { whenNew: "Waits for your estimate" });
}

/** What has become of an item once the student has applied its change, after its name. */
export function doneInWords(action: ValidatedCoachAction) {
  if (isCancellation(action)) return "is canceled this time and comes back the week after";
  if (!action.after) return "was deleted";
  return action.before ? "was updated" : "was added";
}

/** What LoadLens itself says in the chat once the student has decided on a change. */
export const CHAT_SENTENCES = {
  /** After "Lab report was updated." */
  applied: {
    weekly: "LoadLens recalculated the week and left the resulting schedule as a proposal for you to review.",
    courses: "LoadLens recalculated the course draft.",
  },
  undone: {
    weekly: "The last Coach change was undone and the week was recalculated.",
    courses: "The last Coach change was undone and the course draft was recalculated.",
  },
  notApplied: "Proposal canceled. No calendar change was made.",
} as const;

/** A message of the chat without these sentences, whose words name nothing in the planner. */
export function withoutChatSentences(text: string) {
  const { applied, notApplied, undone } = CHAT_SENTENCES;
  return [...Object.values(applied), ...Object.values(undone), notApplied]
    .reduce((rest, sentence) => rest.replaceAll(sentence, " "), text);
}

/** Whether a message of the chat says that the week has changed. What was asked for until then is in it by now. */
export function saysWeekChanged(text: string) {
  return [CHAT_SENTENCES.applied.weekly, CHAT_SENTENCES.undone.weekly].some((sentence) => text.includes(sentence));
}

/** What a change does to a weekly commitment, or null when it does nothing. */
export function courseChangeInWords({ after, before }: CourseCoachAction) {
  return sides(before, after, ({ effort, meetings, title }) => [
    { label: "Name", value: title },
    { label: "Weekly times", value: meetingTimes(meetings) },
    { label: "Workload", value: EFFORT_LABELS[effort] },
  ]);
}
