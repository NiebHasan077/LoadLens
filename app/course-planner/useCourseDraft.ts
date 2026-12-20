import { useMemo, useState } from "react";
import {
  analyzeCoursePlan,
  defaultSelectedCourseIds,
  demoCourseSections,
  demoWeeklyCommitments,
  type WeeklyCommitment,
} from "@/lib/loadlens/course-planner";
import {
  isCoursePlannerSnapshot,
  type CoursePlannerSnapshot,
} from "@/lib/loadlens/persistence";
import type { CourseCoachState } from "@/lib/loadlens/coach-context";
import { usePlannerPersistence } from "../usePlannerPersistence";
import { timeToMinute, type WeeklyTaskDraft } from "./task-draft";

/**
 * The Course Planner's draft semester: the chosen sections, the weekly
 * tasks around them, what they add up to, and their saving. Every change
 * calls `onChange` first, which the caller uses to drop the Coach's undo.
 */
export function useCourseDraft({ onChange }: { onChange: () => void }) {
  const [selectedIds, setSelectedIds] = useState<string[]>([
    ...defaultSelectedCourseIds,
  ]);
  const [commitments, setCommitments] = useState<WeeklyCommitment[]>(
    demoWeeklyCommitments.map((commitment) => ({ ...commitment })),
  );

  function restoreSavedDraft(saved: CoursePlannerSnapshot) {
    setSelectedIds(saved.selectedIds);
    setCommitments(saved.commitments);
  }

  const savedDraft = useMemo<CoursePlannerSnapshot>(
    () => ({ selectedIds, commitments }),
    [commitments, selectedIds],
  );
  const { reset: resetSavedDraft, status: persistenceStatus } = usePlannerPersistence({
    isSnapshot: isCoursePlannerSnapshot,
    restore: restoreSavedDraft,
    scope: "courses",
    snapshot: savedDraft,
  });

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

  function resetDraft() {
    onChange();
    return resetSavedDraft();
  }

  return {
    analysis,
    commitCourseCoachChange,
    commitments,
    currentCourseCoachState,
    deleteTask,
    persistenceStatus,
    resetDraft,
    saveTask,
    selectedCourses,
    selectedIds,
    toggleCourse,
  };
}
