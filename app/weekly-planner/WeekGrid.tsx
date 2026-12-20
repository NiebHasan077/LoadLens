import { DEMO_DATES } from "@/lib/loadlens/fixtures";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
} from "@/lib/loadlens/types";
import {
  calendarHourMarks,
  formatCalendarHour,
} from "@/lib/loadlens/calendar-display";
import {
  DISPLAY_START_MINUTES,
  DISPLAY_END_MINUTES,
  PIXELS_PER_MINUTE,
  CALENDAR_VIEWPORT_HEIGHT,
  DAY_LABELS,
  DAY_NAMES,
  sourceLabels,
  formatTime,
  localDayKey,
  localMinutes,
  localRangeEndMinutes,
  formatMinuteOfDay,
} from "./calendar";

function itemPosition(startAt: string, endAt: string) {
  const start = Math.max(localMinutes(startAt), DISPLAY_START_MINUTES);
  const end = Math.min(localRangeEndMinutes(startAt, endAt), DISPLAY_END_MINUTES);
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
  tasks,
  plan,
  canCreateAt,
  onCreateAt,
  onEditEvent,
  onEditTask,
}: {
  events: FixedEvent[];
  tasks: FlexibleTask[];
  plan: Plan;
  canCreateAt: (date: string, startMinute: number) => boolean;
  onCreateAt: (date: string, startMinute: number) => void;
  onEditEvent: (event: FixedEvent) => void;
  onEditTask: (task: FlexibleTask) => void;
}) {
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
        <div className="corner-label">CDT</div>
        {DEMO_DATES.map((date, index) => (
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

        {DEMO_DATES.map((date) => {
          const dayEvents = events.filter((event) => localDayKey(event.startAt) === date);
          const dayBlocks = plan.blocks.filter((block) => localDayKey(block.startAt) === date);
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
                    aria-label={`Add a flexible task on ${DAY_NAMES[DEMO_DATES.indexOf(date)]} at ${formatMinuteOfDay(slotStart)}`}
                    className="weekly-slot-button"
                    key={slotStart}
                    onClick={() => onCreateAt(date, slotStart)}
                    style={{
                      height: 30 * PIXELS_PER_MINUTE,
                      top: (slotStart - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
                    }}
                    title={`Add flexible task · ${DAY_NAMES[DEMO_DATES.indexOf(date)]} at ${formatMinuteOfDay(slotStart)}`}
                    type="button"
                  />
                ))}
              {dayEvents.map((event) => {
                const position = itemPosition(event.startAt, event.endAt);
                const compact = isCompactBlock(event.startAt, event.endAt);
                return (
                  <button
                    className={`calendar-block fixed ${event.category} ${compact ? "compact" : ""}`}
                    key={event.id}
                    aria-label={`${event.title}, ${formatTime(event.startAt)} to ${formatTime(event.endAt)}, fixed ${sourceLabels[event.source.kind]} item`}
                    onClick={() => onEditEvent(event)}
                    style={position}
                    title={`${event.title}, ${formatTime(event.startAt)}–${formatTime(event.endAt)}. Click to edit.`}
                    type="button"
                  >
                    {compact ? (
                      <span className="compact-line">{event.title} · {formatTime(event.startAt)}</span>
                    ) : (
                      <><strong>{event.title}</strong><span>{formatTime(event.startAt)}</span></>
                    )}
                  </button>
                );
              })}
              {dayBlocks.map((block) => {
                const task = taskById.get(block.taskId);
                if (!task) return null;
                const position = itemPosition(block.startAt, block.endAt);
                const compact = isCompactBlock(block.startAt, block.endAt);
                return (
                  <button
                    className={`calendar-block task ${task.priority} ${compact ? "compact" : ""}`}
                    key={block.id}
                    aria-label={`${task.title}, ${formatTime(block.startAt)} to ${formatTime(block.endAt)}, ${task.priority} task`}
                    onClick={() => onEditTask(task)}
                    style={position}
                    title={`${task.title}, ${formatTime(block.startAt)}–${formatTime(block.endAt)}. Click to edit task constraints.`}
                    type="button"
                  >
                    {compact ? (
                      <span className="compact-line">{task.title} · {formatTime(block.startAt)}</span>
                    ) : (
                      <><strong>{task.title}</strong><span>{formatTime(block.startAt)}</span></>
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
