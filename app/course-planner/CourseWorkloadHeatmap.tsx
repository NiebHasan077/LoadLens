import {
  courseWorkloadForSlot,
  type CourseSection,
  type WeeklyCommitment,
  type WeekdayIndex,
} from "@/lib/loadlens/course-planner";
import {
  calendarHourMarks,
  formatCalendarHour,
} from "@/lib/loadlens/calendar-display";
import {
  DISPLAY_START,
  DISPLAY_END,
  PIXELS_PER_MINUTE,
  CALENDAR_VIEWPORT_HEIGHT,
  DAY_SHORT,
  formatMinute,
} from "./calendar";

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
    { length: (DISPLAY_END - DISPLAY_START) / HEAT_SLOT_MINUTES },
    (_, index) => DISPLAY_START + index * HEAT_SLOT_MINUTES,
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
      <div
        className="course-week-scroll calendar-scroll-window"
        aria-label="Draft semester workload heatmap"
        style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
      >
        <div className="course-week-grid" role="grid">
          <div className="corner-label">CDT</div>
          {DAY_SHORT.map((day) => <div className="course-day-heading" key={day} role="columnheader">{day}</div>)}
          <div className="time-rail" style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}>
            {hours.map((hour) => (
              <span className="time-label" key={hour} style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }}>
                {formatCalendarHour(hour)}
              </span>
            ))}
          </div>
          {DAY_SHORT.map((_, day) => (
            <div
              className="course-day-track course-heat-track"
              key={day}
              role="row"
              style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span aria-hidden="true" className="hour-line" key={hour} style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }} />
              ))}
              {cells.filter((cell) => cell.day === day).map(({ slotStart, workload }) => {
                const details = workload.labels.length ? workload.labels.join(", ") : "Open capacity";
                const label = `${DAY_SHORT[day]} ${formatMinute(slotStart)} to ${formatMinute(slotStart + HEAT_SLOT_MINUTES)}: intensity ${workload.intensity} of 255. ${details}.`;
                return (
                  <div
                    aria-label={label}
                    className="course-heat-cell"
                    key={slotStart}
                    role="gridcell"
                    style={{
                      backgroundColor: heatColor(workload.intensity),
                      height: HEAT_SLOT_MINUTES * PIXELS_PER_MINUTE,
                      top: (slotStart - DISPLAY_START) * PIXELS_PER_MINUTE,
                    }}
                    tabIndex={workload.intensity > 0 ? 0 : undefined}
                    title={label}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
      <p className="course-heatmap-insight">
        <strong>Peak:</strong> {DAY_SHORT[peak.day]} at {formatMinute(peak.slotStart)} · {peak.workload.intensity}/255
        <span>{peak.workload.labels.join(", ") || "Open capacity"}</span>
      </p>
    </div>
  );
}
