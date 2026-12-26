import {
  WEEKDAY_NAMES,
  type CourseSection,
  type WeeklyCommitment,
  type WeeklyMeeting,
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

function blockStyle(meeting: WeeklyMeeting) {
  return {
    top: (meeting.startMinute - DISPLAY_START) * PIXELS_PER_MINUTE,
    height: Math.max(
      22,
      (meeting.endMinute - meeting.startMinute) * PIXELS_PER_MINUTE,
    ),
  };
}

export function CourseWeek({
  selectedCourses,
  commitments,
  conflictingIds,
  onCreateAt,
  onOpenCommitment,
  onOpenCourse,
}: {
  selectedCourses: CourseSection[];
  commitments: WeeklyCommitment[];
  conflictingIds: Set<string>;
  onCreateAt: (day: WeekdayIndex, startMinute: number) => void;
  onOpenCommitment: (commitment: WeeklyCommitment) => void;
  onOpenCourse: (course: CourseSection, meeting: WeeklyMeeting) => void;
}) {
  const hours = calendarHourMarks();
  const clickableSlots = Array.from(
    { length: (DISPLAY_END - DISPLAY_START) / 30 },
    (_, index) => DISPLAY_START + index * 30,
  );

  return (
    <div
      className="course-week-scroll calendar-scroll-window"
      aria-label="Draft semester course schedule"
      style={{ maxHeight: CALENDAR_VIEWPORT_HEIGHT }}
    >
      <div className="course-week-grid">
        <div className="corner-label">CDT</div>
        {DAY_SHORT.map((day) => <div className="course-day-heading" key={day}>{day}</div>)}
        <div
          className="time-rail"
          style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}
        >
          {hours.map((hour) => (
            <span
              className="time-label"
              key={hour}
              style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }}
            >
              {formatCalendarHour(hour)}
            </span>
          ))}
        </div>
        {DAY_SHORT.map((_, day) => {
          const courseMeetings = selectedCourses.flatMap((course, courseIndex) =>
            course.meetings
              .filter((meeting) => meeting.day === day)
              .map((meeting) => ({ course, courseIndex, meeting })),
          );
          const dayCommitments = commitments.flatMap((commitment) =>
            commitment.meetings
              .filter((meeting) => meeting.day === day)
              .map((meeting) => ({ commitment, meeting })),
          );
          const dayOwners = [
            ...courseMeetings.map(({ course, meeting }) => ({ id: course.id, meeting })),
            ...dayCommitments.map(({ commitment, meeting }) => ({ id: commitment.id, meeting })),
          ];
          const overlapStyleFor = (id: string, meeting: WeeklyMeeting) => {
            const overlapping = dayOwners
              .filter(
                (candidate) =>
                  candidate.meeting.startMinute < meeting.endMinute &&
                  meeting.startMinute < candidate.meeting.endMinute,
              )
              .sort((left, right) => left.id.localeCompare(right.id));
            const overlapIndex = overlapping.findIndex((candidate) => candidate.id === id);
            return overlapping.length > 1
              ? {
                  left: `calc(${overlapIndex / overlapping.length * 100}% + 3px)`,
                  right: `calc(${(overlapping.length - overlapIndex - 1) / overlapping.length * 100}% + 3px)`,
                }
              : {};
          };
          return (
            <div
              className="course-day-track"
              key={day}
              style={{ height: (DISPLAY_END - DISPLAY_START) * PIXELS_PER_MINUTE }}
            >
              {hours.map((hour) => (
                <span
                  aria-hidden="true"
                  className="hour-line"
                  key={hour}
                  style={{ top: (hour * 60 - DISPLAY_START) * PIXELS_PER_MINUTE }}
                />
              ))}
              {clickableSlots.map((slotStart) => (
                <button
                  aria-label={`Add a task on ${WEEKDAY_NAMES[day]} at ${formatMinute(slotStart)}`}
                  className="course-slot-button"
                  key={slotStart}
                  onClick={() => onCreateAt(day as WeekdayIndex, slotStart)}
                  style={{
                    height: 30 * PIXELS_PER_MINUTE,
                    top: (slotStart - DISPLAY_START) * PIXELS_PER_MINUTE,
                  }}
                  title={`Add task · ${WEEKDAY_NAMES[day]} at ${formatMinute(slotStart)}`}
                  type="button"
                />
              ))}
              {dayCommitments.map(({ commitment, meeting }) => {
                const compact = meeting.endMinute - meeting.startMinute <= 45;
                return (
                  <button
                    aria-label={`${commitment.title}, ${formatMinute(meeting.startMinute)} to ${formatMinute(meeting.endMinute)}, fixed commitment`}
                    className={`course-block commitment effort-${commitment.effort} ${compact ? "compact" : ""} ${conflictingIds.has(commitment.id) ? "conflict" : ""}`}
                    key={`${commitment.id}-${meeting.startMinute}`}
                    onClick={() => onOpenCommitment(commitment)}
                    style={{ ...blockStyle(meeting), ...overlapStyleFor(commitment.id, meeting) }}
                    title={`${commitment.title}. Click to view or edit.`}
                    type="button"
                  >
                    <strong>{commitment.title}</strong>
                    <span>{formatMinute(meeting.startMinute)}</span>
                  </button>
                );
              })}
              {courseMeetings.map(({ course, courseIndex, meeting }) => {
                return (
                  <button
                    aria-label={`${course.code} ${course.title}, ${formatMinute(meeting.startMinute)} to ${formatMinute(meeting.endMinute)}${conflictingIds.has(course.id) ? ", has a conflict" : ""}`}
                    className={`course-block selected course-${courseIndex % 4} ${conflictingIds.has(course.id) ? "conflict" : ""}`}
                    key={`${course.id}-${meeting.day}-${meeting.startMinute}`}
                    onClick={() => onOpenCourse(course, meeting)}
                    style={{ ...blockStyle(meeting), ...overlapStyleFor(course.id, meeting) }}
                    title={`${course.code} ${course.title}. Click for course details.`}
                    type="button"
                  >
                    <strong>{course.code}</strong>
                    <span>{course.title}</span>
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
