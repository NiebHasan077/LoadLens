// The quick-start list of common weekly tasks.
import type { WeeklyTaskDraft } from "./task-draft";

export const commonTaskTemplates: Array<{
  label: string;
  description: string;
  accent: string;
  draft: WeeklyTaskDraft;
}> = [
  {
    label: "Commute",
    description: "Weekday travel",
    accent: "↗",
    draft: {
      title: "Commute to campus",
      days: [0, 1, 2, 3, 4],
      startTime: "08:00",
      endTime: "08:30",
      effort: "light",
    },
  },
  {
    label: "Lunch",
    description: "Flexible midday break",
    accent: "◐",
    draft: {
      title: "Lunch",
      days: [0, 1, 2, 3, 4],
      startTime: "12:00",
      endTime: "12:30",
      effort: "light",
    },
  },
  {
    label: "Sports",
    description: "Two afternoons",
    accent: "●",
    draft: {
      title: "Afternoon sports",
      days: [1, 3],
      startTime: "16:00",
      endTime: "17:30",
      effort: "moderate",
    },
  },
  {
    label: "Campus job",
    description: "Recurring work shift",
    accent: "◆",
    draft: {
      title: "Campus job",
      days: [0, 2, 4],
      startTime: "14:00",
      endTime: "16:00",
      effort: "high",
    },
  },
  {
    label: "Study block",
    description: "Evening focus time",
    accent: "✦",
    draft: {
      title: "Study block",
      days: [1, 3],
      startTime: "18:00",
      endTime: "19:30",
      effort: "high",
    },
  },
  {
    label: "Club meeting",
    description: "Weekly activity",
    accent: "◎",
    draft: {
      title: "Club meeting",
      days: [2],
      startTime: "17:00",
      endTime: "18:00",
      effort: "moderate",
    },
  },
];
