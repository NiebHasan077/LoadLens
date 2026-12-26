import type {
  FixedEvent,
  FlexibleTask,
  Plan,
} from "@/lib/loadlens/types";
import { formatTime, formatWeekday } from "@/lib/loadlens/calendar-display";
import { PRIORITY_LABELS } from "@/lib/loadlens/labels";
import { sourceLabels } from "./calendar";

export function ScheduleList({
  events,
  moved,
  tasks,
  plan,
  startedBefore,
  timeZone,
}: {
  events: FixedEvent[];
  moved: Map<string, string>;
  tasks: FlexibleTask[];
  plan: Plan;
  startedBefore: number;
  timeZone: string;
}) {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const rows = [
    ...events.map((event) => ({
      id: event.id,
      title: event.title,
      startAt: event.startAt,
      endAt: event.endAt,
      kind: `Fixed · ${sourceLabels[event.source.kind]}`,
    })),
    ...plan.blocks.flatMap((block) => {
      const task = taskById.get(block.taskId);
      return task
        ? [
            {
              id: block.id,
              title: task.title,
              startAt: block.startAt,
              endAt: block.endAt,
              kind: [
                PRIORITY_LABELS[task.priority],
                Date.parse(block.startAt) < startedBefore ? "Counts as done" : "Planned",
                ...(moved.has(block.id) ? [moved.get(block.id)] : []),
              ].join(" · "),
            },
          ]
        : [];
    }),
  ].sort((left, right) => Date.parse(left.startAt) - Date.parse(right.startAt));

  return (
    <details className="schedule-list">
      <summary>View an accessible schedule list</summary>
      <ol>
        {rows.map((row) => (
          <li key={row.id}>
            <time dateTime={row.startAt}>
              {formatWeekday(row.startAt, timeZone)} · {formatTime(row.startAt, timeZone)}–{formatTime(row.endAt, timeZone)}
            </time>
            <strong>{row.title}</strong>
            <span>{row.kind}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
