import {
  demoCourseSections,
  WEEKDAY_NAMES,
  type CoursePlanAnalysis,
  type WeeklyCommitment,
} from "@/lib/loadlens/course-planner";
import { DAY_SHORT, formatMinute } from "./calendar";

/** What the selection means: the load of each day, overlaps, lunch and transitions. */
export function CourseInsightsCard({
  analysis,
  commitments,
}: {
  analysis: CoursePlanAnalysis;
  commitments: WeeklyCommitment[];
}) {
  const allNames = new Map([
    ...demoCourseSections.map((course) => [course.id, `${course.code} ${course.title}`] as const),
    ...commitments.map((item) => [item.id, item.title] as const),
  ]);
  const maximumLoad = Math.max(
    1,
    ...analysis.dailyLoad.map((day) => day.occupiedMinutes),
  );
  return (
    <section className="course-insights-card">
      <div>
        <span className="section-kicker">Capacity and tradeoffs</span>
        <h2>What this selection means</h2>
      </div>
      <div className="daily-load-list">
        {analysis.dailyLoad.map((day) => (
          <div className="daily-load-row" key={day.day}>
            <span>{DAY_SHORT[day.day]}</span>
            <div><i style={{ width: `${day.occupiedMinutes / maximumLoad * 100}%` }} /></div>
            <strong>{Math.round(day.occupiedMinutes / 6) / 10}h</strong>
          </div>
        ))}
      </div>
      <div className="course-issues">
        {analysis.conflicts.length > 0 ? (
          analysis.conflicts.map((conflict, index) => (
            <article className="course-issue error" key={`${conflict.leftId}-${conflict.rightId}-${index}`}>
              <strong>{WEEKDAY_NAMES[conflict.day]} overlap</strong>
              <p>
                {allNames.get(conflict.leftId)} conflicts with {allNames.get(conflict.rightId)} from {formatMinute(conflict.startMinute)} to {formatMinute(conflict.endMinute)}.
              </p>
            </article>
          ))
        ) : (
          <article className="course-issue good">
            <strong>No meeting overlaps</strong>
            <p>All selected sections fit around the sample work and commute commitments.</p>
          </article>
        )}
        <article className={analysis.lunchPressureDays.length ? "course-issue warning" : "course-issue good"}>
          <strong>Lunch window</strong>
          <p>
            {analysis.lunchPressureDays.length
              ? `Less than 30 free minutes on ${analysis.lunchPressureDays.map((day) => WEEKDAY_NAMES[day]).join(", ")}.`
              : "Every class day keeps at least 30 free minutes between 11:30 AM and 2:00 PM."}
          </p>
        </article>
        <article className="course-issue neutral">
          <strong>Tight transitions</strong>
          <p>{analysis.tightTransitions} transition{analysis.tightTransitions === 1 ? "" : "s"} leave less than 30 minutes between commitments.</p>
        </article>
      </div>
    </section>
  );
}
