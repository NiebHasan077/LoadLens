import { formatDuration } from "./calendar-display.ts";
import { studyHours, weekOf } from "./planner-week.ts";
import { PRIORITY_RANK } from "./scheduling-helpers.ts";
import type {
  ImportedTaskDraft,
  Plan,
  PlanningSettings,
  SchedulingInput,
  SourceReference,
  UnscheduledWork,
} from "./types.ts";
import { addDays, localDate, weekDates } from "./zoned-time.ts";

// Work that finds no time in a week is missing when it is due in that week, or
// so soon after it that the days in between cannot hold it. All other work can
// wait for the weeks that follow.

/** How much of the study hours after the week counts as free. Classes, meals and the reserve take the rest. */
const FREE_SHARE = 0.5;

function minutesLeft(works: ReadonlyArray<Pick<UnscheduledWork, "remainingMinutes">>) {
  return works.reduce((total, { remainingMinutes }) => total + remainingMinutes, 0);
}

/** The study hours of the weeks after this one, until they come to so many minutes. */
function hoursAfter(settings: PlanningSettings, minutes: number) {
  const { dates: [monday], timeZone } = weekOf(settings);
  const hours: Array<{ start: number; end: number }> = [];
  for (let days = 7, found = 0; found < minutes; days += 7) {
    for (const { endAt, preference, startAt } of studyHours({ dates: weekDates(addDays(monday, days)), timeZone })) {
      if (preference !== "allowed") continue;
      const [start, end] = [Date.parse(startAt), Date.parse(endAt)];
      hours.push({ start, end });
      found += (end - start) / 60_000;
    }
  }
  return hours;
}

/**
 * The tasks whose Unscheduled Work can still be done after the week. The most
 * important ones get the hours before their deadlines first, and what then no
 * longer fits cannot wait. A task that starts only after the week waits in any
 * case, since nothing in this week could help it.
 */
export function workThatCanWait(
  { settings, tasks }: Pick<SchedulingInput, "settings" | "tasks">,
  unscheduled: ReadonlyArray<Omit<UnscheduledWork, "reason">>,
): Set<string> {
  const hours = hoursAfter(settings, minutesLeft(unscheduled) / FREE_SHARE);
  const freeUntil = (deadline: number) => FREE_SHARE * hours.reduce((minutes, { end, start }) =>
    minutes + Math.max(0, Math.min(end, deadline) - start) / 60_000, 0);
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const works = unscheduled.flatMap(({ remainingMinutes, taskId }) => {
    const task = taskById.get(taskId);
    if (!task) return [];
    const deadline = Date.parse(task.deadlineAt);
    const startsLater = Date.parse(task.earliestStartAt) >= Date.parse(settings.horizonEndAt);
    return [{ deadline, free: freeUntil(deadline), rank: PRIORITY_RANK[task.priority], remainingMinutes, startsLater, taskId }];
  }).sort((left, right) => left.rank - right.rank
    || left.deadline - right.deadline
    || left.taskId.localeCompare(right.taskId));
  const waiting: typeof works = [];
  for (const work of works) {
    const together = [...waiting, work].sort((left, right) => left.deadline - right.deadline);
    let needed = 0;
    const fits = together.every(({ deadline, free, remainingMinutes }) => {
      needed += remainingMinutes;
      return deadline < work.deadline || needed <= free;
    });
    if (fits || work.startsLater) waiting.push(work);
  }
  return new Set(waiting.map(({ taskId }) => taskId));
}

/** What a student reads about the Unscheduled Work of a task, such as "2h cannot fit before its deadline". */
export function unscheduledInWords(minutes: number, canWait: boolean) {
  return `${formatDuration(minutes)} ${canWait ? "can wait until the week after" : "cannot fit before its deadline"}`;
}

/** The minutes of Unscheduled Work that can wait, which are all that the plan's numbers do not call missing. */
export function waitingMinutes({ metrics, unscheduled }: Pick<Plan, "metrics" | "unscheduled">) {
  return minutesLeft(unscheduled)
    - metrics.unscheduledMustMinutes - metrics.unscheduledShouldMinutes - metrics.unscheduledCouldMinutes;
}

/**
 * The deadlines without an estimate, the first one first. Those after the last
 * day of the week that follows this one are apart, because a syllabus brings
 * the deadlines of a whole term.
 */
export function draftsByDeadline(drafts: readonly ImportedTaskDraft[], settings: PlanningSettings) {
  const { dates, timeZone } = weekOf(settings);
  const lastDay = addDays(dates[6], 7);
  const dueAt = ({ deadlineAt }: ImportedTaskDraft) => deadlineAt ? Date.parse(deadlineAt) : 0;
  const isSoon = ({ deadlineAt }: ImportedTaskDraft) => !deadlineAt || localDate(deadlineAt, timeZone) <= lastDay;
  const inOrder = [...drafts].sort((left, right) => dueAt(left) - dueAt(right));
  return { lastDay, later: inOrder.filter((draft) => !isSoon(draft)), soon: inOrder.filter(isSoon) };
}

/** A deadline that becomes a task once the student has said how long its work takes. */
export type ImportedDeadline = Pick<ImportedTaskDraft, "id" | "title" | "source"> & { deadlineAt: string };

/**
 * A deadline without an estimate, as the Coach gets it. A page that is older than
 * its source sends none, and could not take the task that the Coach makes of it.
 */
export type WaitingDeadline = Omit<ImportedDeadline, "source"> & { source?: SourceReference };

/** What the Coach needs of the deadlines without an estimate. */
export function waitingDeadlines(drafts: readonly ImportedTaskDraft[]): ImportedDeadline[] {
  return drafts.flatMap(({ deadlineAt, id, source, title }) => deadlineAt ? [{ id, title, deadlineAt, source }] : []);
}

/**
 * How many of the week's deadlines have no estimate yet. The plan leaves them
 * out, so it cannot say whether they fit. One that is over at `from` is no work
 * any more.
 */
export function deadlinesLeftOut(
  drafts: ReadonlyArray<Pick<ImportedTaskDraft, "deadlineAt">>,
  settings: PlanningSettings,
  from: string,
) {
  const { dates, timeZone } = weekOf(settings);
  return drafts.filter(({ deadlineAt }) =>
    deadlineAt && Date.parse(deadlineAt) > Date.parse(from) && localDate(deadlineAt, timeZone) <= dates[6]).length;
}
