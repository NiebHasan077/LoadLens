import { meetingTimes } from "@/lib/loadlens/calendar-display";
import { demoCourseSections } from "@/lib/loadlens/course-planner";
import type { WeeklyTaskDraft } from "./task-draft";
import { commonTaskTemplates } from "./task-templates";

/**
 * The left column: quick-start weekly tasks, and the candidate sections
 * with a checkbox each that puts it in the draft or takes it out.
 */
export function CoursePicker({
  onStartFromTemplate,
  onToggleCourse,
  selectedIds,
}: {
  onStartFromTemplate: (draft: WeeklyTaskDraft) => void;
  onToggleCourse: (id: string) => void;
  selectedIds: string[];
}) {
  return (
    <aside className="course-picker-card">
      <section className="common-task-library" aria-labelledby="common-task-heading">
        <div>
          <span className="section-kicker">Quick start</span>
          <h3 id="common-task-heading">Common weekly tasks</h3>
          <p>Choose one, then edit the days and time before adding it.</p>
        </div>
        <div className="common-task-options">
          {commonTaskTemplates.map((template) => (
            <button
              key={template.label}
              onClick={() => onStartFromTemplate(template.draft)}
              type="button"
            >
              <i aria-hidden="true">{template.accent}</i>
              <span><strong>{template.label}</strong><small>{template.description}</small></span>
            </button>
          ))}
        </div>
      </section>
      <div className="section-heading compact">
        <div>
          <span className="section-kicker">Mock registration data</span>
          <h2>Candidate sections</h2>
        </div>
        <span className="count-badge">{selectedIds.length} selected</span>
      </div>
      <div className="course-options">
        {demoCourseSections.map((course) => {
          const selected = selectedIds.includes(course.id);
          return (
            <label className={`course-option ${selected ? "selected" : ""}`} key={course.id}>
              <input
                checked={selected}
                data-testid={`course-toggle-${course.id}`}
                onChange={() => onToggleCourse(course.id)}
                type="checkbox"
              />
              <span className="course-check" aria-hidden="true">{selected ? "✓" : "+"}</span>
              <span className="course-option-copy">
                <span><b>{course.code}</b> · Section {course.section}</span>
                <strong>{course.title}</strong>
                <small>{meetingTimes(course.meetings)}</small>
              </span>
              <span className="credit-pill">{course.credits} cr</span>
            </label>
          );
        })}
      </div>
      <p className="mock-note">Scroll to explore more sample sections. Course records remain mock data for the prototype.</p>
    </aside>
  );
}
