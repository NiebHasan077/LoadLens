import {
  courseWorkloadForSlot,
  WEEKDAY_NAMES,
  type CourseSection,
  type WeeklyCommitment,
  type WeekdayIndex,
} from "@/lib/loadlens/course-planner";
import {
  CALENDAR_END_MINUTE,
  CALENDAR_START_MINUTE,
  calendarHourMarks,
  formatCalendarHour,
} from "@/lib/loadlens/calendar-display";
import { DAY_HEIGHT, placeInDay, topOf } from "../week-layout";
import { WeekWindow } from "../WeekWindow";
import { DAY_SHORT, formatMinute } from "./calendar";

const HEAT_SLOT_MINUTES = 30;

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

export function CourseWorkloadHeatmap({
  selectedCourses,
  commitments,
}: {
  selectedCourses: CourseSection[];
  commitments: WeeklyCommitment[];
}) {
  const hours = calendarHourMarks();
  const slots = Array.from(
    { length: (CALENDAR_END_MINUTE - CALENDAR_START_MINUTE) / HEAT_SLOT_MINUTES },
    (_, index) => CALENDAR_START_MINUTE + index * HEAT_SLOT_MINUTES,
  );
  const cells = ([0, 1, 2, 3, 4] as WeekdayIndex[]).flatMap((day) =>
    slots.map((slotStart) => ({
      day,
      slotStart,
      workload: courseWorkloadForSlot(
        day,
        slotStart,
        HEAT_SLOT_MINUTES,
        selectedCourses,
        commitments,
      ),
    })),
  );
  const peak = cells.reduce((current, cell) =>
    cell.workload.intensity > current.workload.intensity ? cell : current,
  );

  return (
    <div className="course-heatmap-aligned">
      <WeekWindow className="course-week-scroll" label="Draft semester workload heatmap">
        {/* Each day is a row here, whose name is the day. Its heading on the screen is above it. */}
        <div aria-label="Workload of each half hour" className="course-week-grid" role="grid">
          <div aria-hidden="true" className="corner-label" />
          {DAY_SHORT.map((day) => <div aria-hidden="true" className="course-day-heading" key={day}>{day}</div>)}
          <div aria-hidden="true" className="time-rail" style={{ height: DAY_HEIGHT }}>
            {hours.map((hour) => (
              <span className="time-label" key={hour} style={{ top: topOf(hour * 60) }}>
                {formatCalendarHour(hour)}
              </span>
            ))}
          </div>
          {DAY_SHORT.map((_, day) => (
            <div
              aria-label={WEEKDAY_NAMES[day]}
              className="course-day-track course-heat-track"
              key={day}
              role="row"
              style={{ height: DAY_HEIGHT }}
            >
              {hours.map((hour) => (
                <span aria-hidden="true" className="hour-line" key={hour} style={{ top: topOf(hour * 60) }} />
              ))}
              {cells.filter((cell) => cell.day === day).map(({ slotStart, workload }) => {
                const details = workload.labels.length ? workload.labels.join(", ") : "Open capacity";
                const label = `${DAY_SHORT[day]} ${formatMinute(slotStart)} to ${formatMinute(slotStart + HEAT_SLOT_MINUTES)}: intensity ${workload.intensity} of 255. ${details}.`;
                return (
                  <div
                    aria-label={label}
                    className="course-heat-cell"
                    data-intensity={workload.intensity}
                    key={slotStart}
                    role="gridcell"
                    style={{
                      backgroundColor: heatColor(workload.intensity),
                      ...placeInDay(slotStart, slotStart + HEAT_SLOT_MINUTES),
                    }}
                    tabIndex={-1}
                    title={label}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </WeekWindow>
      <p className="course-heatmap-insight">
        <strong>Peak:</strong> {DAY_SHORT[peak.day]} at {formatMinute(peak.slotStart)} · {peak.workload.intensity}/255
        <span>{peak.workload.labels.join(", ") || "Open capacity"}</span>
      </p>
    </div>
  );
}
