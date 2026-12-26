import { useMemo, useState } from "react";
import {
  analyzeCoursePlan,
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
} from "@/lib/loadlens/course-planner";
import {
  isCoursePlannerSnapshot,
  type CoursePlannerSnapshot,
} from "@/lib/loadlens/persistence";
import type { CourseCoachState } from "@/lib/loadlens/coach-context";
import { usePlannerPersistence } from "../usePlannerPersistence";
import { timeToMinute, type WeeklyTaskDraft } from "./task-draft";

/** What the planner shows a student who has saved nothing yet. */
const SAMPLE_DRAFT: CoursePlannerSnapshot = {
  selectedIds: [...defaultSelectedCourseIds],
  commitments: demoWeeklyCommitments,
};

const RESET_QUESTION = "Delete your saved course draft and start again? This cannot be undone.";

/**
 * The Course Planner's draft semester: the chosen sections, the weekly
 * tasks around them, what they add up to, and their saving. Every change
 * calls `onChange` first, which the caller uses to drop the Coach's undo.
 */
export function useCourseDraft({ onChange }: { onChange: () => void }) {
  const [selectedIds, setSelectedIds] = useState(SAMPLE_DRAFT.selectedIds);
  const [commitments, setCommitments] = useState(SAMPLE_DRAFT.commitments);

  function restoreSavedDraft(saved: CoursePlannerSnapshot) {
    setSelectedIds(saved.selectedIds);
    setCommitments(saved.commitments);
  }

  const savedDraft = useMemo<CoursePlannerSnapshot>(
    () => ({ selectedIds, commitments }),
    [commitments, selectedIds],
  );
  const { ready, reset: resetSavedDraft, status: persistenceStatus } = usePlannerPersistence({
    isSnapshot: isCoursePlannerSnapshot,
    restore: restoreSavedDraft,
    scope: "courses",
    snapshot: savedDraft,
  });

  const hasOwnWork = JSON.stringify(savedDraft) !== JSON.stringify(SAMPLE_DRAFT);

  const selectedCourses = useMemo(
    () => demoCourseSections.filter((course) => selectedIds.includes(course.id)),
    [selectedIds],
  );
  const analysis = useMemo(
    () => analyzeCoursePlan(selectedCourses, commitments),
    [selectedCourses, commitments],
  );

  function toggleCourse(id: string) {
    onChange();
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((courseId) => courseId !== id)
        : [...current, id],
    );
  }

  /** Updates the weekly task `editingId`, or adds a student task when it is null. */
  function saveTask(draft: WeeklyTaskDraft, editingId: string | null) {
    onChange();
    const startMinute = timeToMinute(draft.startTime);
    const endMinute = timeToMinute(draft.endTime);
    if (editingId !== null) {
      setCommitments((current) => current.map((commitment) =>
        commitment.id === editingId
          ? {
              ...commitment,
              title: draft.title,
              effort: draft.effort,
              meetings: draft.days.map((day) => ({ day, startMinute, endMinute })),
            }
          : commitment,
      ));
    } else {
      setCommitments((current) => [
        ...current,
        {
          id: `student-task-${Date.now()}`,
          title: draft.title,
          effort: draft.effort,
          source: "student",
          meetings: draft.days.map((day) => ({ day, startMinute, endMinute })),
        },
      ]);
    }
  }

  function deleteTask(id: string) {
    onChange();
    setCommitments((current) => current.filter((commitment) => commitment.id !== id));
  }

  function currentCourseCoachState(): CourseCoachState {
    return { selectedCourses, commitments };
  }

  /** Stores the tasks of a Coach change the student confirmed, or of its undo. */
  function commitCourseCoachChange(nextState: CourseCoachState) {
    onChange();
    setCommitments(nextState.commitments);
  }

  /** Shows the draft from a student's file in place of the one on screen. */
  function loadCopy(saved: CoursePlannerSnapshot) {
    onChange();
    restoreSavedDraft(saved);
  }

  function resetDraft() {
    const mayHoldMore = persistenceStatus === "load-failed";
    if ((hasOwnWork || mayHoldMore) && !window.confirm(RESET_QUESTION)) return;
    onChange();
    resetSavedDraft();
  }

  return {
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
  };
}
