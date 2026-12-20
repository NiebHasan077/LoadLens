import type {
  FixedEvent,
  FlexibleTask,
  Plan,
} from "@/lib/loadlens/types";
import { sourceLabels, formatTime } from "./calendar";

export function ScheduleList({
  events,
  tasks,
  plan,
}: {
  events: FixedEvent[];
  tasks: FlexibleTask[];
  plan: Plan;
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
              kind: `${task.priority[0].toUpperCase()}${task.priority.slice(1)} · Planned`,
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
              {new Intl.DateTimeFormat("en-US", {
                timeZone: "America/Chicago",
                weekday: "short",
              }).format(new Date(row.startAt))}{" "}
              · {formatTime(row.startAt)}–{formatTime(row.endAt)}
            </time>
            <strong>{row.title}</strong>
            <span>{row.kind}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
