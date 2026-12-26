import type { PlannerWeek } from "@/lib/loadlens/planner-week";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
  Priority,
} from "@/lib/loadlens/types";
import {
  calendarHourMarks,
  formatCalendarHour,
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
  formatMinuteOfDay,
} from "./calendar";

const HEAT_SLOT_MINUTES = 30;

const eventEffortWeights: Record<FixedEvent["category"], number> = {
  exam: 1,
  work: 0.78,
  class: 0.72,
  meeting: 0.58,
  travel: 0.25,
  personal: 0.18,
};

const taskEffortWeights: Record<Priority, number> = {
  must: 0.92,
  should: 0.58,
  could: 0.36,
};

function workloadForSlot(
  date: string,
  slotStart: number,
  slotMinutes: number,
  events: FixedEvent[],
  taskById: Map<string, FlexibleTask>,
  plan: Plan,
  timeZone: string,
) {
  const slotEnd = slotStart + slotMinutes;
  const contributions = [
    ...events
      .filter((event) => localDate(event.startAt, timeZone) === date)
      .map((event) => ({
        label: event.title,
        start: localMinuteOfDay(event.startAt, timeZone),
        end: rangeEndMinute(event.startAt, event.endAt, timeZone),
        weight: eventEffortWeights[event.category],
      })),
    ...plan.blocks
      .filter((block) => localDate(block.startAt, timeZone) === date)
      .map((block) => {
        const task = taskById.get(block.taskId);
        return {
          label: task?.title ?? "Flexible task",
          start: localMinuteOfDay(block.startAt, timeZone),
          end: rangeEndMinute(block.startAt, block.endAt, timeZone),
          weight: task ? taskEffortWeights[task.priority] : 0.5,
        };
      }),
  ]
    .map((item) => ({
      ...item,
      overlap: Math.max(
        0,
        Math.min(item.end, slotEnd) - Math.max(item.start, slotStart),
      ),
    }))
    .filter((item) => item.overlap > 0);

  const load = contributions.reduce(
    (total, item) => total + (item.overlap / slotMinutes) * item.weight,
    0,
  );
  const occupiedMinutes = Math.min(
    slotMinutes,
    contributions.reduce((total, item) => total + item.overlap, 0),
  );

  return {
    intensity: Math.round(Math.min(1, load) * 255),
    occupiedMinutes,
    labels: contributions.map((item) => item.label),
  };
}

function heatColor(intensity: number) {
  const stops = [
    { at: 0, color: [249, 247, 241] },
    { at: 0.25, color: [248, 217, 174] },
    { at: 0.5, color: [244, 154, 99] },
    { at: 0.75, color: [211, 66, 70] },
    { at: 1, color: [91, 16, 43] },
  ];
  const amount = Math.max(0, Math.min(1, intensity / 255));
  const upperIndex = Math.min(
    stops.length - 1,
    Math.max(1, stops.findIndex((stop) => amount <= stop.at)),
  );
  const lower = stops[upperIndex - 1];
  const upper = stops[upperIndex];
  const progress = (amount - lower.at) / (upper.at - lower.at);
  const color = lower.color.map((channel, index) =>
    Math.round(channel + (upper.color[index] - channel) * progress),
  );
  return `rgb(${color.join(", ")})`;
}

export function WorkloadHeatmap({
  events,
  tasks,
  plan,
  week,
}: {
  events: FixedEvent[];
  tasks: FlexibleTask[];
  plan: Plan;
  week: PlannerWeek;
}) {
  const { dates, timeZone } = week;
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const heatSlots = Array.from(
    { length: (DISPLAY_END_MINUTES - DISPLAY_START_MINUTES) / HEAT_SLOT_MINUTES },
    (_, index) => DISPLAY_START_MINUTES + index * HEAT_SLOT_MINUTES,
  );
  const hours = calendarHourMarks();
  const cells = dates.flatMap((date, dayIndex) =>
    heatSlots.map((slotStart) => ({
      date,
      dayIndex,
      slotStart,
      workload: workloadForSlot(
        date,
        slotStart,
        HEAT_SLOT_MINUTES,
        events,
        taskById,
        plan,
        timeZone,
      ),
    })),
  );
  const peak = cells.reduce(
    (current, cell) =>
      cell.workload.intensity > current.workload.intensity ? cell : current,
    cells[0],
  );

  return (
    <div className="heatmap-aligned">
      <div
        className="week-scroll calendar-scroll-window"
        aria-label="Weekly workload intensity by weekday and time"
        style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
      >
        <div className="week-grid heatmap-week-grid" role="grid">
          <div className="corner-label">{zoneLabel(week)}</div>
          {dates.map((date, index) => (
            <div className="day-heading" key={date} role="columnheader">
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
          {dates.map((date, dayIndex) => (
            <div
              className="day-track heatmap-track"
              key={date}
              role="row"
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
              {cells
                .filter((cell) => cell.date === date)
                .map(({ slotStart, workload }) => {
                  const details = workload.labels.length
                    ? workload.labels.join(", ")
                    : "Open capacity";
                  const accessibleLabel = `${DAY_LABELS[dayIndex]} ${formatMinuteOfDay(slotStart)} to ${formatMinuteOfDay(slotStart + HEAT_SLOT_MINUTES)}: intensity ${workload.intensity} of 255, ${workload.occupiedMinutes} minutes occupied. ${details}.`;
                  return (
                    <div
                      aria-label={accessibleLabel}
                      className="calendar-heat-cell"
                      data-intensity={workload.intensity}
                      key={slotStart}
                      role="gridcell"
                      style={{
                        backgroundColor: heatColor(workload.intensity),
                        height: HEAT_SLOT_MINUTES * PIXELS_PER_MINUTE,
                        top: (slotStart - DISPLAY_START_MINUTES) * PIXELS_PER_MINUTE,
                      }}
                      tabIndex={workload.intensity > 0 ? 0 : undefined}
                      title={accessibleLabel}
                    />
                  );
                })}
            </div>
          ))}
        </div>
      </div>
      <p className="heatmap-insight">
        <strong>Peak:</strong> {DAY_LABELS[peak.dayIndex]} at {formatMinuteOfDay(peak.slotStart)} · {peak.workload.intensity}/255
        <span>{peak.workload.labels.join(", ")}</span>
      </p>
    </div>
  );
}
