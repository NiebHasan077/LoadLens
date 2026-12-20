// A weekly task as the Course Planner's editor holds it, and what the editor
// can open on.
import type {
  CourseSection,
  WeeklyCommitment,
  WeeklyEffort,
  WeeklyMeeting,
  WeekdayIndex,
} from "@/lib/loadlens/course-planner";
import { LATEST_EDITABLE_MINUTE } from "@/lib/loadlens/calendar-display";

export const emptyTaskDraft = {
  title: "",
  days: [] as WeekdayIndex[],
  startTime: "16:00",
  endTime: "17:00",
  effort: "moderate" as WeeklyEffort,
};

export type WeeklyTaskDraft = typeof emptyTaskDraft;

export type CourseCalendarTarget =
  | { kind: "create"; draft: WeeklyTaskDraft }
  | { kind: "commitment"; commitment: WeeklyCommitment }
  | { kind: "course"; course: CourseSection; meeting: WeeklyMeeting };

export function minuteToTimeInput(minute: number) {
  const safeMinute = Math.min(LATEST_EDITABLE_MINUTE, Math.max(0, minute));
  const hour = Math.floor(safeMinute / 60);
  const minutes = safeMinute % 60;
  return `${hour.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}`;
}

export function draftFromCommitment(commitment: WeeklyCommitment): WeeklyTaskDraft {
  const firstMeeting = commitment.meetings[0];
  return {
    title: commitment.title,
    days: commitment.meetings.map((meeting) => meeting.day).sort(),
    startTime: minuteToTimeInput(firstMeeting.startMinute),
    endTime: minuteToTimeInput(firstMeeting.endMinute),
    effort: commitment.effort,
  };
}

export function timeToMinute(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}
