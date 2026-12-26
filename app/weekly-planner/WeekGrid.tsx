import type { PlannerWeek } from "@/lib/loadlens/planner-week";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
  ScheduledTaskBlock,
} from "@/lib/loadlens/types";
import {
  calendarHourMarks,
  DAY_NAMES,
  formatCalendarHour,
  formatTime,
  rangeEndMinute,
  zoneLabel,
} from "@/lib/loadlens/calendar-display";
import { localDate, localMinuteOfDay } from "@/lib/loadlens/zoned-time";
import {
  DISPLAY_START_MINUTES,
  DISPLAY_END_MINUTES,
  PIXELS_PER_MINUTE,
  CALENDAR_VIEWPORT_HEIGHT,
  DAY_LABELS,
  sourceLabels,
  formatMinuteOfDay,
} from "./calendar";

function itemPosition(startAt: string, endAt: string, timeZone: string) {
  const start = Math.max(localMinuteOfDay(startAt, timeZone), DISPLAY_START_MINUTES);
  const end = Math.min(rangeEndMinute(startAt, endAt, timeZone), DISPLAY_END_MINUTES);
  return {
    top: (start - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
    height: Math.max(24, (end - start) * PIXELS_PER_MINUTE),
  };
}

function isCompactBlock(startAt: string, endAt: string) {
  return (Date.parse(endAt) - Date.parse(startAt)) / 60000 <= 45;
}

export function WeekGrid({
  events,
  moved,
  tasks,
  plan,
  canCreateAt,
  onCreateAt,
  onEditEvent,
  onEditTask,
  startedBefore,
  week,
}: {
  events: FixedEvent[];
  /** The blocks that an AI plan starts at another time, by id, with words for it. */
  moved: Map<string, string>;
  tasks: FlexibleTask[];
  plan: Plan;
  canCreateAt: (date: string, startMinute: number) => boolean;
  onCreateAt: (date: string, startMinute: number) => void;
  onEditEvent: (event: FixedEvent) => void;
  /** With the block that was pressed, when its time has started. */
  onEditTask: (task: FlexibleTask, startedBlock?: ScheduledTaskBlock) => void;
  /** A block that starts before this has started, and counts as done. */
  startedBefore: number;
  week: PlannerWeek;
}) {
  const { dates, timeZone } = week;
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const hours = calendarHourMarks();
  const clickableSlots = Array.from(
    { length: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) / 30 },
    (_, index) => DISPLAY_START_MINUTES + index * 30,
  );
  return (
    <div
      className="week-scroll calendar-scroll-window"
      aria-label="Proposed weekly plan"
      style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
    >
      <div className="week-grid">
        <div className="corner-label">{zoneLabel(week)}</div>
        {dates.map((date, index) => (
          <div className="day-heading" key={date}>
            <span>{DAY_LABELS[index]}</span>
            <strong>{Number(date.slice(-2))}</strong>
          </div>
        ))}

        <div className="time-rail" style={{ height: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}>
          {hours.map((hour) => (
            <span
              className="time-label"
              key={hour}
              style={{ top: (hour * 60 - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
            >
              {formatCalendarHour(hour)}
            </span>
          ))}
        </div>

        {dates.map((date, day) => {
          const dayEvents = events.filter((event) => localDate(event.startAt, timeZone) === date);
          const dayBlocks = plan.blocks.filter((block) => localDate(block.startAt, timeZone) === date);
          return (
            <div
              className="day-track"
              key={date}
              style={{ height: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span
                  aria-hidden="true"
                  className="hour-line"
                  key={hour}
                  style={{ top: (hour * 60 - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE }}
                />
              ))}
              {clickableSlots
                .filter((slotStart) => canCreateAt(date, slotStart))
                .map((slotStart) => (
                  <button
                    aria-label={`Add a flexible task on ${DAY_NAMES[day]} at ${formatMinuteOfDay(slotStart)}`}
                    className="weekly-slot-button"
                    key={slotStart}
                    onClick={() => onCreateAt(date, slotStart)}
                    style={{
                      height: 30 * PIXELS_PER_MINUTE,
                      top: (slotStart - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
                    }}
                    title={`Add flexible task · ${DAY_NAMES[day]} at ${formatMinuteOfDay(slotStart)}`}
                    type="button"
                  />
                ))}
              {dayEvents.map((event) => {
                const position = itemPosition(event.startAt, event.endAt, timeZone);
                const compact = isCompactBlock(event.startAt, event.endAt);
                return (
                  <button
                    className={`calendar-block fixed ${event.category} ${compact ? "compact" : ""}`}
                    key={event.id}
                    aria-label={`${event.title}, ${formatTime(event.startAt, timeZone)} to ${formatTime(event.endAt, timeZone)}, fixed ${sourceLabels[event.source.kind]} item`}
                    onClick={() => onEditEvent(event)}
                    style={position}
                    title={`${event.title}, ${formatTime(event.startAt, timeZone)}–${formatTime(event.endAt, timeZone)}. Click to edit.`}
                    type="button"
                  >
                    {compact ? (
                      <span className="compact-line">{event.title} · {formatTime(event.startAt, timeZone)}</span>
                    ) : (
                      <><strong>{event.title}</strong><span>{formatTime(event.startAt, timeZone)}</span></>
                    )}
                  </button>
                );
              })}
              {dayBlocks.map((block) => {
                const task = taskById.get(block.taskId);
                if (!task) return null;
                const position = itemPosition(block.startAt, block.endAt, timeZone);
                const compact = isCompactBlock(block.startAt, block.endAt);
                const move = moved.has(block.id) ? `, ${moved.get(block.id)}` : "";
                const hasStarted = Date.parse(block.startAt) < startedBefore;
                const isOver = Date.parse(block.endAt) < startedBefore;
                const name = `${task.title}, ${formatTime(block.startAt, timeZone)} to ${formatTime(block.endAt, timeZone)}${move}`;
                const title = isOver ? `✓ ${task.title}` : task.title;
                return (
                  <button
                    className={`calendar-block task ${task.priority} ${compact ? "compact" : ""} ${move ? "moved" : ""}`}
                    key={block.id}
                    aria-label={`${name}${hasStarted ? ", counts as done" : ""}, ${task.priority} task`}
                    onClick={() => onEditTask(task, hasStarted ? block : undefined)}
                    style={position}
                    title={hasStarted
                      ? `${name}. It counts as done. Click to say that you did not do it, or to edit the task.`
                      : `${name}. Click to edit task constraints.`}
                    type="button"
                  >
                    {compact ? (
                      <span className="compact-line">{title} · {formatTime(block.startAt, timeZone)}</span>
                    ) : (
                      <><strong>{title}</strong><span>{formatTime(block.startAt, timeZone)}</span></>
                    )}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
