"use client";

import { useMemo, useState } from "react";
import { AccountCard, AccountNews } from "./Account";
import { AiConsentCard } from "./AiConsent";
import { LoadLensCoach } from "./LoadLensCoach";
import { ContextualCoachCard } from "./ContextualCoachCard";
import { PlannerCopy } from "./PlannerCopy";
import { WEEKDAY_NAMES, type CoursePlanAnalysis, type WeekdayIndex } from "@/lib/loadlens/course-planner";
import { savesChanges, type PersistenceStatus } from "@/lib/loadlens/persistence";
import type { CoachSession, CoachSessionAction } from "@/lib/loadlens/coach-session";
import { buildCourseCoachContext } from "@/lib/loadlens/coach-context";
import { selectCourseContextualPrompt } from "@/lib/loadlens/contextual-prompts";
import { LATEST_EDITABLE_MINUTE } from "@/lib/loadlens/calendar-display";
import {
  emptyTaskDraft,
  type WeeklyTaskDraft,
  type CourseCalendarTarget,
  minuteToTimeInput,
} from "./course-planner/task-draft";
import { CourseCalendarDialog } from "./course-planner/CourseCalendarDialog";
import { CourseInsightsCard } from "./course-planner/CourseInsightsCard";
import { OutdatedNotice } from "./OutdatedNotice";
import { CoursePicker } from "./course-planner/CoursePicker";
import {
  type CourseCalendarView,
  CourseScheduleCard,
} from "./course-planner/CourseScheduleCard";
import { useCourseCoach } from "./course-planner/useCourseCoach";
import { useCourseDraft } from "./course-planner/useCourseDraft";

const persistenceLabels: Record<PersistenceStatus, string> = {
  loading: "Loading saved draft…",
  saving: "Saving…",
  saved: "Draft saved",
  error: "Storage unavailable",
  "load-failed": "Saved draft did not load. Changes are not saved; reload to try again.",
  outdated: "Changes not saved",
};

/** The days with the most occupied time, with short names when several tie. */
function BusiestDays({ analysis }: { analysis: CoursePlanAnalysis }) {
  const names = analysis.busiestDays.map((day) => WEEKDAY_NAMES[day]);
  const hours = Math.round(analysis.busiestDayMinutes / 60 * 10) / 10;
  if (names.length < 2) {
    return (
      <article>
        <span>Busiest day</span>
        <strong>{names[0] ?? "None"}</strong>
        <small>{hours} occupied hours</small>
      </article>
    );
  }
  return (
    <article>
      <span>Busiest days</span>
      <strong>{new Intl.ListFormat("en-US").format(names.map((name) => name.slice(0, 3)))}</strong>
      <small>{hours} occupied hours each</small>
    </article>
  );
}

export function CoursePlanner({
  coachSession,
  onCoachDispatch,
}: {
  coachSession: CoachSession;
  onCoachDispatch: (action: CoachSessionAction) => void;
}) {
  const {
    analysis,
    commitCourseCoachChange,
    commitments,
    currentCourseCoachState,
    deleteTask,
    hasOwnWork,
    loadCopy,
    persistenceStatus,
    ready,
    resetDraft,
    savedDraft,
    saveTask,
    selectedCourses,
    selectedIds,
    toggleCourse,
  } = useCourseDraft({
    onChange: () => onCoachDispatch({ type: "set-undo", undo: null }),
  });
  const [calendarView, setCalendarView] = useState<CourseCalendarView>("schedule");
  const [calendarTarget, setCalendarTarget] = useState<CourseCalendarTarget | null>(null);

  const courseContextualCard = useMemo(
    () => selectCourseContextualPrompt(buildCourseCoachContext({
      selectedCourses,
      commitments,
    })),
    [commitments, selectedCourses],
  );

  const {
    applyCoachProposal,
    closeCoach,
    coachOpen,
    courseCoachButtonRef,
    openCoach,
    openCoachForTarget,
    openCoachFromContextualPrompt,
    requestCourseCoach,
    undoCoachChange,
  } = useCourseCoach({
    commitCourseCoachChange,
    courseSession: coachSession,
    currentCourseCoachState,
    dispatch: onCoachDispatch,
  });

  function discussCalendarItem(
    target: Exclude<CourseCalendarTarget, { kind: "create" }>,
  ) {
    setCalendarTarget(null);
    openCoachForTarget(target);
  }

  function startFromTemplate(template: WeeklyTaskDraft) {
    setCalendarTarget({
      kind: "create",
      draft: { ...template, days: [...template.days] },
    });
  }

  function startAtCalendarSlot(day: WeekdayIndex, startMinute: number) {
    setCalendarTarget({
      kind: "create",
      draft: {
        ...emptyTaskDraft,
        days: [day],
        startTime: minuteToTimeInput(startMinute),
        endTime: minuteToTimeInput(Math.min(LATEST_EDITABLE_MINUTE, startMinute + 60)),
      },
    });
  }

  function saveCalendarTask(draft: WeeklyTaskDraft) {
    saveTask(draft, calendarTarget?.kind === "commitment" ? calendarTarget.commitment.id : null);
    setCalendarTarget(null);
  }

  function deleteCalendarTask(id: string) {
    deleteTask(id);
    setCalendarTarget(null);
  }

  return (
    <section className="course-planner-page" data-testid="course-planner">
      {calendarTarget && (
        <CourseCalendarDialog
          key={calendarTarget.kind === "course"
            ? `course-${calendarTarget.course.id}-${calendarTarget.meeting.day}`
            : calendarTarget.kind === "commitment"
              ? `commitment-${calendarTarget.commitment.id}`
              : `create-${calendarTarget.draft.days.join("-")}-${calendarTarget.draft.startTime}`}
          onClose={() => setCalendarTarget(null)}
          onDelete={deleteCalendarTask}
          onDiscuss={discussCalendarItem}
          onSave={saveCalendarTask}
          target={calendarTarget}
        />
      )}
      <LoadLensCoach
        isOpen={coachOpen}
        onApplyProposal={applyCoachProposal}
        onClose={closeCoach}
        onDispatch={onCoachDispatch}
        onRequest={requestCourseCoach}
        onUndo={undoCoachChange}
        planner="courses"
        session={coachSession}
      />
      <div className="course-intro">
        <div>
          <p className="eyebrow">Start-of-semester planning</p>
          <h1 tabIndex={-1}>Build a semester that fits your life.</h1>
          <p className="intro-copy">
            Select candidate sections, add your weekly commitments, and see conflicts,
            daily load, lunch pressure, and workload intensity before registration.
          </p>
        </div>
        {ready && (
          <div className="course-intro-side">
            <div className={`course-verdict ${analysis.conflicts.length ? "has-conflicts" : "clear"}`}>
              <span className="status-kicker">Draft schedule</span>
              <strong>{analysis.conflicts.length ? "Conflict detected" : "No overlaps"}</strong>
              <p>
                {analysis.conflicts.length
                  ? `${analysis.conflicts.length} meeting overlap${analysis.conflicts.length === 1 ? " needs" : "s need"} a different section.`
                  : "Selected courses fit around the fixed commitments in this sample."}
              </p>
            </div>
            <ContextualCoachCard
              card={courseContextualCard}
              onAsk={openCoachFromContextualPrompt}
            />
          </div>
        )}
      </div>

      {persistenceStatus === "outdated" && <OutdatedNotice shown="draft" />}
      {ready && <AccountNews planner="courses" status={persistenceStatus} />}
      <div className="planner-storage-bar">
        <span className={`storage-status ${persistenceStatus}`} role="status">
          <i /> {persistenceLabels[persistenceStatus]}
        </span>
        {ready && savesChanges(persistenceStatus) && (
          <span>Course selections and weekly tasks are kept after refresh.</span>
        )}
        {ready && persistenceStatus !== "outdated" && (
          <button className="reset-data-button" onClick={resetDraft} type="button">
            Reset course draft
          </button>
        )}
      </div>

      {/* What a student changed here before the draft has loaded would be lost to it. */}
      {ready && (
        <>
          <section className="course-metrics" aria-label="Course plan metrics">
            <article><span>Selected courses</span><strong>{analysis.selectedCourseCount}</strong></article>
            <article><span>Credits</span><strong>{analysis.selectedCredits}</strong></article>
            <article><span>Schedule conflicts</span><strong>{analysis.conflicts.length}</strong></article>
            <BusiestDays analysis={analysis} />
          </section>

          <div className="course-planner-grid">
            <CoursePicker
              onStartFromTemplate={startFromTemplate}
              onToggleCourse={toggleCourse}
              selectedIds={selectedIds}
            />

            <div className="course-plan-main">
              <CourseScheduleCard
                calendarView={calendarView}
                coachButtonRef={courseCoachButtonRef}
                commitments={commitments}
                conflicts={analysis.conflicts}
                onAddTask={() => startFromTemplate(emptyTaskDraft)}
                onAskCoach={openCoach}
                onCalendarViewChange={setCalendarView}
                onCreateAt={startAtCalendarSlot}
                onOpenCommitment={(commitment) => setCalendarTarget({ kind: "commitment", commitment })}
                onOpenCourse={(course, meeting) => setCalendarTarget({ kind: "course", course, meeting })}
                onRemoveTask={deleteTask}
                selectedCourses={selectedCourses}
              />

              <CourseInsightsCard analysis={analysis} commitments={commitments} />
            </div>
          </div>

          <AccountCard status={persistenceStatus} />
          <PlannerCopy
            contents="course draft"
            hasOwnWork={hasOwnWork}
            onLoad={loadCopy}
            planner="courses"
            state={savedDraft}
            status={persistenceStatus}
          />
        </>
      )}
      <AiConsentCard />
    </section>
  );
}
