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
  dayAndTimes,
  drawnRange,
  formatCalendarHour,
  formatTime,
  openHalfHours,
  rangeEndMinute,
  zoneLabel,
} from "@/lib/loadlens/calendar-display";
import { localDate, localMinuteOfDay } from "@/lib/loadlens/zoned-time";
import { DAY_HEIGHT, placeInDay, topOf } from "../week-layout";
import { WeekWindow } from "../WeekWindow";
import { DAY_LABELS, formatMinuteOfDay, sourceLabels } from "./calendar";

/** The text on a block, on one line where there is room for no more. */
function BlockText({ isCompact, start, title }: { isCompact: boolean; start: string; title: string }) {
  return isCompact
    ? <span className="compact-line">{title} · {start}</span>
    : <><strong>{title}</strong><span>{start}</span></>;
}

function isCompactBlock({ endAt, startAt }: { startAt: string; endAt: string }) {
  return (Date.parse(endAt) - Date.parse(startAt)) / 60000 <= 45;
}

type Style = { height: number; top: number };

function EventBlock({ event, onEdit, style, timeZone }: {
  event: FixedEvent;
  onEdit: (event: FixedEvent) => void;
  style: Style;
  timeZone: string;
}) {
  const [start, end] = [event.startAt, event.endAt].map((time) => formatTime(time, timeZone));
  const isCompact = isCompactBlock(event);
  return (
    <button
      aria-label={`${event.title}, ${dayAndTimes(event, timeZone)}, fixed ${sourceLabels[event.source.kind]} item`}
      className={`calendar-block fixed ${event.category} ${isCompact ? "compact" : ""}`}
      onClick={() => onEdit(event)}
      style={style}
      tabIndex={-1}
      title={`${event.title}, ${start}–${end}. Click to edit.`}
      type="button"
    >
      <BlockText isCompact={isCompact} start={start} title={event.title} />
    </button>
  );
}

function TaskBlock({ block, move, onEdit, startedBefore, style, task, timeZone }: {
  block: ScheduledTaskBlock;
  /** Words for where the AI moved it from, when it did. */
  move: string | undefined;
  onEdit: (task: FlexibleTask, startedBlock?: ScheduledTaskBlock) => void;
  startedBefore: number;
  style: Style;
  task: FlexibleTask;
  timeZone: string;
}) {
  const hasStarted = Date.parse(block.startAt) < startedBefore;
  const isOver = Date.parse(block.endAt) < startedBefore;
  const isCompact = isCompactBlock(block);
  const name = `${task.title}, ${dayAndTimes(block, timeZone)}${move ? `, ${move}` : ""}`;
  return (
    <button
      aria-label={`${name}${hasStarted ? ", counts as done" : ""}, ${task.priority} task`}
      className={`calendar-block task ${task.priority} ${isCompact ? "compact" : ""} ${move ? "moved" : ""}`}
      onClick={() => onEdit(task, hasStarted ? block : undefined)}
      style={style}
      tabIndex={-1}
      title={hasStarted
        ? `${name}. It counts as done. Click to say that you did not do it, or to edit the task.`
        : `${name}. Click to edit task constraints.`}
      type="button"
    >
      <BlockText
        isCompact={isCompact}
        start={formatTime(block.startAt, timeZone)}
        title={isOver ? `✓ ${task.title}` : task.title}
      />
    </button>
  );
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

  /** What a day shows, in the order of time, which is that of the arrow keys and of a screen reader. */
  function itemsOn(date: string, day: number) {
    const isOnDay = ({ startAt }: { startAt: string }) => localDate(startAt, timeZone) === date;
    const drawn = ({ endAt, startAt }: { startAt: string; endAt: string }) => drawnRange({
      startMinute: localMinuteOfDay(startAt, timeZone),
      endMinute: rangeEndMinute(startAt, endAt, timeZone),
    });
    const blocks = [
      ...events.filter(isOnDay).map((event) => {
        const { endMinute, startMinute } = drawn(event);
        const style = placeInDay(startMinute, endMinute);
        return {
          element: <EventBlock event={event} key={event.id} onEdit={onEditEvent} style={style} timeZone={timeZone} />,
          endMinute,
          startMinute,
        };
      }),
      ...plan.blocks.filter(isOnDay).flatMap((block) => {
        const task = taskById.get(block.taskId);
        if (!task) return [];
        const { endMinute, startMinute } = drawn(block);
        return [{
          element: (
            <TaskBlock
              block={block}
              key={block.id}
              move={moved.get(block.id)}
              onEdit={onEditTask}
              startedBefore={startedBefore}
              style={placeInDay(startMinute, endMinute)}
              task={task}
              timeZone={timeZone}
            />
          ),
          endMinute,
          startMinute,
        }];
      }),
    ];
    const halfHours = openHalfHours(blocks).filter((start) => canCreateAt(date, start)).map((startMinute) => ({
      element: (
        <button
          aria-label={`Add a flexible task on ${DAY_NAMES[day]} at ${formatMinuteOfDay(startMinute)}`}
          className="weekly-slot-button"
          key={startMinute}
          onClick={() => onCreateAt(date, startMinute)}
          style={placeInDay(startMinute, startMinute + 30)}
          tabIndex={-1}
          title={`Add flexible task · ${DAY_NAMES[day]} at ${formatMinuteOfDay(startMinute)}`}
          type="button"
        />
      ),
      startMinute,
    }));
    return [...halfHours, ...blocks]
      .sort((left, right) => left.startMinute - right.startMinute)
      .map(({ element }) => element);
  }

  return (
    <WeekWindow className="week-scroll" label="Proposed weekly plan">
      <div className="week-grid">
        <div className="corner-label">{zoneLabel(week)}</div>
        {dates.map((date, index) => (
          <div className="day-heading" key={date}>
            <span>{DAY_LABELS[index]}</span>
            <strong>{Number(date.slice(-2))}</strong>
          </div>
        ))}

        <div className="time-rail" style={{ height: DAY_HEIGHT }}>
          {hours.map((hour) => (
            <span className="time-label" key={hour} style={{ top: topOf(hour * 60) }}>
              {formatCalendarHour(hour)}
            </span>
          ))}
        </div>

        {dates.map((date, day) => (
          <div className="day-track" key={date} style={{ height: DAY_HEIGHT }}>
            {hours.map((hour) => (
              <span aria-hidden="true" className="hour-line" key={hour} style={{ top: topOf(hour * 60) }} />
            ))}
            {itemsOn(date, day)}
          </div>
        ))}
      </div>
    </WeekWindow>
  );
}
