import {
  WEEKDAY_NAMES,
  type CourseSection,
  type WeeklyCommitment,
  type WeeklyMeeting,
  type WeekdayIndex,
} from "@/lib/loadlens/course-planner";
import {
  calendarHourMarks,
  drawnRange,
  formatCalendarHour,
  openHalfHours,
} from "@/lib/loadlens/calendar-display";
import { DAY_HEIGHT, placeInDay, topOf } from "../week-layout";
import { WeekWindow } from "../WeekWindow";
import { DAY_SHORT, formatMinute } from "./calendar";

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

  return (
    <WeekWindow className="course-week-scroll" label="Draft semester course schedule">
      <div className="course-week-grid">
        <div className="corner-label" />
        {DAY_SHORT.map((day) => <div className="course-day-heading" key={day}>{day}</div>)}
        <div className="time-rail" style={{ height: DAY_HEIGHT }}>
          {hours.map((hour) => (
            <span className="time-label" key={hour} style={{ top: topOf(hour * 60) }}>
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
          const times = ({ endMinute, startMinute }: WeeklyMeeting) =>
            `${WEEKDAY_NAMES[day]}, ${formatMinute(startMinute)} to ${formatMinute(endMinute)}`;
          const blocks = [
            ...dayCommitments.map(({ commitment, meeting }) => {
              const compact = meeting.endMinute - meeting.startMinute <= 45;
              const { endMinute, startMinute } = drawnRange(meeting);
              return {
                element: (
                  <button
                    aria-label={`${commitment.title}, ${times(meeting)}, fixed commitment`}
                    className={`course-block commitment effort-${commitment.effort} ${compact ? "compact" : ""} ${conflictingIds.has(commitment.id) ? "conflict" : ""}`}
                    key={`${commitment.id}-${meeting.startMinute}`}
                    onClick={() => onOpenCommitment(commitment)}
                    style={{ ...placeInDay(startMinute, endMinute), ...overlapStyleFor(commitment.id, meeting) }}
                    tabIndex={-1}
                    title={`${commitment.title}. Click to view or edit.`}
                    type="button"
                  >
                    <strong>{commitment.title}</strong>
                    <span>{formatMinute(meeting.startMinute)}</span>
                  </button>
                ),
                endMinute,
                startMinute,
              };
            }),
            ...courseMeetings.map(({ course, courseIndex, meeting }) => {
              const { endMinute, startMinute } = drawnRange(meeting);
              return {
                element: (
                  <button
                    aria-label={`${course.code} ${course.title}, ${times(meeting)}${conflictingIds.has(course.id) ? ", has a conflict" : ""}`}
                    className={`course-block selected course-${courseIndex % 4} ${conflictingIds.has(course.id) ? "conflict" : ""}`}
                    key={`${course.id}-${meeting.day}-${meeting.startMinute}`}
                    onClick={() => onOpenCourse(course, meeting)}
                    style={{ ...placeInDay(startMinute, endMinute), ...overlapStyleFor(course.id, meeting) }}
                    tabIndex={-1}
                    title={`${course.code} ${course.title}. Click for course details.`}
                    type="button"
                  >
                    <strong>{course.code}</strong>
                    <span>{course.title}</span>
                  </button>
                ),
                endMinute,
                startMinute,
              };
            }),
          ];
          const halfHours = openHalfHours(blocks).map((startMinute) => ({
            element: (
              <button
                aria-label={`Add a task on ${WEEKDAY_NAMES[day]} at ${formatMinute(startMinute)}`}
                className="course-slot-button"
                key={startMinute}
                onClick={() => onCreateAt(day as WeekdayIndex, startMinute)}
                style={placeInDay(startMinute, startMinute + 30)}
                tabIndex={-1}
                title={`Add task · ${WEEKDAY_NAMES[day]} at ${formatMinute(startMinute)}`}
                type="button"
              />
            ),
            startMinute,
          }));
          return (
            <div className="course-day-track" key={day} style={{ height: DAY_HEIGHT }}>
              {hours.map((hour) => (
                <span aria-hidden="true" className="hour-line" key={hour} style={{ top: topOf(hour * 60) }} />
              ))}
              {/* In the order of time, which is that of the arrow keys and of a screen reader. */}
              {[...halfHours, ...blocks]
                .sort((left, right) => left.startMinute - right.startMinute)
                .map(({ element }) => element)}
            </div>
          );
        })}
      </div>
    </WeekWindow>
  );
}
