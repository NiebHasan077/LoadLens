import type { RefObject } from "react";
import type { PlannerWeek } from "@/lib/loadlens/planner-week";
import type {
  FixedEvent,
  FlexibleTask,
  Plan,
  ScheduledTaskBlock,
  WorkRhythm,
} from "@/lib/loadlens/types";
import { AiPlanMarker } from "./AiPlanMarker";
import { CancelledEvents } from "./CancelledEvents";
import { engineLabel, moveLabel } from "./plan-text";
import { ScheduleList } from "./ScheduleList";
import type { WeeklyPlannerState } from "./useWeeklyPlanner";
import { WeekGrid } from "./WeekGrid";
import { WishesField } from "./WishesField";
import { WorkloadHeatmap } from "./WorkloadHeatmap";
import { WorkRhythmSelect } from "./WorkRhythm";

export type CalendarView = "schedule" | "heatmap";

/**
 * The week on a calendar or as a workload heatmap, with the planner's actions
 * above it: work rhythm, Plan with AI, the Coach, a calendar or a syllabus to
 * import, and a new event or task.
 */
export function CalendarCard({
  aiPlan: { changeWishes, comparison, isWaiting, notice, wishes },
  calendarView,
  canCreateAt,
  cancelled,
  coachButtonRef,
  events,
  hasWorkLeft,
  isCanvasConnected,
  isNextWeek,
  onAddEvent,
  onAddTask,
  onAskCoach,
  onCalendarViewChange,
  onCreateAt,
  onEditEvent,
  onEditTask,
  onImport,
  onPlanWithAi,
  onPutEventBack,
  onReadSyllabus,
  onUseLocalPlan,
  onWorkRhythmChange,
  plan,
  planWithAiRef,
  startedBefore,
  tasks,
  week,
  workRhythm,
}: {
  aiPlan: Pick<WeeklyPlannerState["aiPlan"], "changeWishes" | "comparison" | "isWaiting" | "notice" | "wishes">;
  calendarView: CalendarView;
  canCreateAt: (date: string, startMinute: number) => boolean;
  /** The classes and work shifts that do not take place in this week. */
  cancelled: FixedEvent[];
  coachButtonRef: RefObject<HTMLButtonElement | null>;
  events: FixedEvent[];
  hasWorkLeft: boolean;
  isCanvasConnected: boolean;
  isNextWeek: boolean;
  onAddEvent: () => void;
  onAddTask: () => void;
  onAskCoach: (trigger: HTMLButtonElement) => void;
  onCalendarViewChange: (view: CalendarView) => void;
  onCreateAt: (date: string, startMinute: number) => void;
  onEditEvent: (event: FixedEvent) => void;
  onEditTask: (task: FlexibleTask, startedBlock?: ScheduledTaskBlock) => void;
  onImport: () => void;
  /** Does nothing while an AI plan is on its way. */
  onPlanWithAi: () => void;
  onPutEventBack: (id: string) => void;
  /** Null where no AI is set up, without which nothing reads a syllabus. */
  onReadSyllabus: (() => void) | null;
  onUseLocalPlan: () => void;
  onWorkRhythmChange: (workRhythm: WorkRhythm) => void;
  plan: Plan;
  planWithAiRef: RefObject<HTMLButtonElement | null>;
  startedBefore: number;
  tasks: FlexibleTask[];
  week: PlannerWeek;
  workRhythm: WorkRhythm;
}) {
  const isAiPlan = comparison !== null;
  const moved = new Map((comparison?.moves ?? []).map((move) => [move.block.id, moveLabel(move, week.timeZone)]));
  return (
    <section aria-labelledby="calendar-title" className="calendar-card" tabIndex={-1}>
      <div className="section-heading">
        <div>
          <span className="section-kicker">
            {calendarView === "heatmap" ? "30-minute effort signal" : engineLabel(isAiPlan)}
          </span>
          <h2 id="calendar-title">{calendarView === "heatmap" ? "Weekly workload intensity" : "Your capacity map"}</h2>
          {calendarView === "heatmap" ? (
            <p className="section-description">
              Weekdays remain in columns and time runs vertically. Darker half-hour cells indicate greater workload intensity.
            </p>
          ) : (
            <p className="section-description">
              Click an open half-hour space to add a flexible task. LoadLens replans after you confirm it.
            </p>
          )}
        </div>
        <div className="calendar-controls">
          <div className="calendar-toolbar">
            <div className="calendar-action-row">
              <WorkRhythmSelect onChange={onWorkRhythmChange} value={workRhythm} />
              <button
                // While the AI works it only looks turned off, so that it keeps the keyboard focus.
                aria-disabled={isWaiting}
                aria-label={isAiPlan ? "Try another AI plan" : "Plan with AI"}
                className="ghost-button"
                disabled={!hasWorkLeft}
                onClick={onPlanWithAi}
                ref={planWithAiRef}
                type="button"
              >
                {isWaiting ? "Planning…" : isAiPlan ? "↻ Try another AI plan" : "✦ Plan with AI"}
              </button>
              <button
                className="coach-open-button"
                onClick={(event) => onAskCoach(event.currentTarget)}
                ref={coachButtonRef}
                type="button"
              >
                <span aria-hidden="true">✦</span> Ask LoadLens
              </button>
              <button className="ghost-button" onClick={onAddEvent} type="button">
                + Add event
              </button>
              <button className="primary-button" onClick={onAddTask} type="button">
                + Add task
              </button>
            </div>
            <button className="ghost-button" onClick={onImport} type="button">
              {isCanvasConnected ? "Update from Canvas" : "Import calendar"}
            </button>
            {onReadSyllabus && (
              <button className="ghost-button" onClick={onReadSyllabus} type="button">
                Read a syllabus
              </button>
            )}
            <div className="view-toggle" aria-label="Calendar display">
              <button
                aria-pressed={calendarView === "schedule"}
                className={calendarView === "schedule" ? "active" : ""}
                onClick={() => onCalendarViewChange("schedule")}
                type="button"
              >
                Schedule
              </button>
              <button
                aria-pressed={calendarView === "heatmap"}
                className={calendarView === "heatmap" ? "active" : ""}
                data-testid="heatmap-toggle"
                onClick={() => onCalendarViewChange("heatmap")}
                type="button"
              >
                Workload heatmap
              </button>
            </div>
          </div>
          {calendarView === "schedule" ? (
            <div className="legend" aria-label="Calendar legend">
              <span><i className="legend-fixed" /> Fixed</span>
              <span><i className="legend-must" /> Must</span>
              <span><i className="legend-should" /> Should</span>
              <span><i className="legend-could" /> Could</span>
              {moved.size > 0 && <span><i className="legend-moved" /> Moved by the AI</span>}
            </div>
          ) : (
            <div className="heat-scale" role="img" aria-label="Continuous workload intensity scale from 0 rest to 255 peak effort">
              <div className="heat-scale-bar" aria-hidden="true" />
              <div className="heat-scale-labels">
                <span><b>0</b> Rest</span>
                <span><b>128</b> Focus</span>
                <span><b>255</b> Peak</span>
              </div>
              <small>Duration × effort</small>
            </div>
          )}
        </div>
      </div>
      {hasWorkLeft && (
        <WishesField
          isWaiting={isWaiting}
          key={week.dates[0]}
          onChange={changeWishes}
          onPlan={onPlanWithAi}
          value={wishes}
        />
      )}
      <AiPlanMarker
        comparison={comparison}
        isWaiting={isWaiting}
        notice={notice}
        onUseLocalPlan={onUseLocalPlan}
        plan={plan}
        wishes={wishes}
      />
      {calendarView === "heatmap" ? (
        <WorkloadHeatmap
          events={events}
          plan={plan}
          tasks={tasks}
          week={week}
        />
      ) : (
        <WeekGrid
          canCreateAt={canCreateAt}
          events={events}
          moved={moved}
          onCreateAt={onCreateAt}
          onEditEvent={onEditEvent}
          onEditTask={onEditTask}
          plan={plan}
          startedBefore={startedBefore}
          tasks={tasks}
          week={week}
        />
      )}
      <CancelledEvents
        events={cancelled}
        isNextWeek={isNextWeek}
        onPutBack={onPutEventBack}
        timeZone={week.timeZone}
      />
      <ScheduleList
        events={events}
        moved={moved}
        plan={plan}
        startedBefore={startedBefore}
        tasks={tasks}
        timeZone={week.timeZone}
      />
    </section>
  );
}
