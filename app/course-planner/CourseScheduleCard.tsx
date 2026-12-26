import type { RefObject } from "react";
import type {
  CourseConflict,
  CourseSection,
  WeekdayIndex,
  WeeklyCommitment,
  WeeklyMeeting,
} from "@/lib/loadlens/course-planner";
import { DAY_SHORT } from "./calendar";
import { CourseWeek } from "./CourseWeek";
import { CourseWorkloadHeatmap } from "./CourseWorkloadHeatmap";

export type CourseCalendarView = "schedule" | "heatmap";

/**
 * The draft week on a calendar or as a workload heatmap, with the
 * student's own tasks above it and the actions that go with it: the Coach,
 * a new weekly task, and the choice of view.
 */
export function CourseScheduleCard({
  calendarView,
  coachButtonRef,
  commitments,
  conflicts,
  onAddTask,
  onAskCoach,
  onCalendarViewChange,
  onCreateAt,
  onOpenCommitment,
  onOpenCourse,
  onRemoveTask,
  selectedCourses,
}: {
  calendarView: CourseCalendarView;
  coachButtonRef: RefObject<HTMLButtonElement | null>;
  commitments: WeeklyCommitment[];
  conflicts: CourseConflict[];
  onAddTask: () => void;
  onAskCoach: (trigger: HTMLButtonElement) => void;
  onCalendarViewChange: (view: CourseCalendarView) => void;
  onCreateAt: (day: WeekdayIndex, startMinute: number) => void;
  onOpenCommitment: (commitment: WeeklyCommitment) => void;
  onOpenCourse: (course: CourseSection, meeting: WeeklyMeeting) => void;
  onRemoveTask: (id: string) => void;
  selectedCourses: CourseSection[];
}) {
  const conflictingIds = new Set(
    conflicts.flatMap((conflict) => [conflict.leftId, conflict.rightId]),
  );
  const studentTasks = commitments.filter((commitment) => commitment.source === "student");
  return (
    <section aria-labelledby="draft-schedule-title" className="course-schedule-card" tabIndex={-1}>
      <div className="section-heading">
        <div>
          <span className="section-kicker">{calendarView === "schedule" ? "Immediate visual check" : "30-minute effort signal"}</span>
          <h2 id="draft-schedule-title">{calendarView === "schedule" ? "Draft weekly schedule" : "Draft workload heatmap"}</h2>
          <p className="section-description">
            {calendarView === "heatmap"
              ? "The axes match the schedule. Darker cells combine time occupied with task effort."
              : "Click an open time to add a task, or select any block to see its details."}
          </p>
        </div>
        <div className="course-calendar-controls">
          <button
            className="coach-open-button"
            onClick={(event) => onAskCoach(event.currentTarget)}
            ref={coachButtonRef}
            type="button"
          >
            <span aria-hidden="true">✦</span> Ask LoadLens
          </button>
          <button className="primary-button" onClick={onAddTask} type="button">
            + Add weekly task
          </button>
          <div className="view-toggle" aria-label="Course planner display">
            <button aria-pressed={calendarView === "schedule"} className={calendarView === "schedule" ? "active" : ""} onClick={() => onCalendarViewChange("schedule")} type="button">Schedule</button>
            <button aria-pressed={calendarView === "heatmap"} className={calendarView === "heatmap" ? "active" : ""} data-testid="course-heatmap-toggle" onClick={() => onCalendarViewChange("heatmap")} type="button">Workload heatmap</button>
          </div>
          {calendarView === "schedule" ? (
            <div className="legend" aria-label="Course schedule legend">
              <span><i className="legend-fixed" /> Weekly task</span>
              <span><i className="legend-should" /> Selected course</span>
              <span><i className="legend-conflict" /> Conflict</span>
            </div>
          ) : (
            <div className="heat-scale" role="img" aria-label="Continuous course-plan workload intensity from 0 to 255">
              <div className="heat-scale-bar" aria-hidden="true" />
              <div className="heat-scale-labels"><span><b>0</b> Rest</span><span><b>128</b> Focus</span><span><b>255</b> Peak</span></div>
            </div>
          )}
        </div>
      </div>

      {studentTasks.length > 0 && (
        <div className="student-weekly-tasks" aria-label="Student-added weekly tasks">
          <span>Your tasks</span>
          {studentTasks.map((task) => (
            <span className="student-task-chip" key={task.id}>{task.title} · {task.meetings.map((meeting) => DAY_SHORT[meeting.day]).join("/")}<button aria-label={`Remove ${task.title}`} onClick={() => onRemoveTask(task.id)} type="button">×</button></span>
          ))}
        </div>
      )}

      {calendarView === "heatmap" ? (
        <CourseWorkloadHeatmap commitments={commitments} selectedCourses={selectedCourses} />
      ) : (
        <CourseWeek
          commitments={commitments}
          conflictingIds={conflictingIds}
          onCreateAt={onCreateAt}
          onOpenCommitment={onOpenCommitment}
          onOpenCourse={onOpenCourse}
          selectedCourses={selectedCourses}
        />
      )}
    </section>
  );
}
