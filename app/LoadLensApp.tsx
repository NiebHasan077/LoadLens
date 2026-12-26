"use client";

import { useCallback, useState } from "react";
import { CoursePlanner } from "./CoursePlanner";
import { LoadLensCoach } from "./LoadLensCoach";
import {
  createCoachSessions,
  reduceCoachSession,
  type CoachSessionAction,
} from "@/lib/loadlens/coach-session";
import type { CoachPlanner } from "@/lib/loadlens/coach-contracts";
import type { CalendarView } from "./weekly-planner/CalendarCard";
import { OpeningWeek } from "./weekly-planner/StartingWeek";
import { WeeklyPlanner } from "./weekly-planner/WeeklyPlanner";
import { useCanvasCalendar } from "./weekly-planner/useCanvasCalendar";
import { useWeeklyPlanner } from "./weekly-planner/useWeeklyPlanner";
import { useWeeklyCoach } from "./weekly-planner/useWeeklyCoach";
import { AppHeader } from "./AppHeader";
import { OutdatedNotice } from "./OutdatedNotice";
import { useFocusKeeper } from "./useFocusKeeper";
import { useWorkspaceView } from "./useWorkspaceView";

/**
 * Both planners and what they share: the header, the Coach's sessions, and the
 * week, which stays in place while the Course Planner is on screen.
 */
export function LoadLensApp() {
  const [workspaceView, showView] = useWorkspaceView();
  const [calendarView, setCalendarView] = useState<CalendarView>("schedule");
  const [coachSessions, setCoachSessions] = useState(createCoachSessions);

  const dispatchCoach = useCallback((
    planner: CoachPlanner,
    action: CoachSessionAction,
  ) => {
    setCoachSessions((current) => ({
      ...current,
      [planner]: reduceCoachSession(current[planner], action),
    }));
  }, []);

  const planner = useWeeklyPlanner({
    isShown: workspaceView === "week",
    onReplan: () => dispatchCoach("weekly", { type: "set-undo", undo: null }),
  });
  const coach = useWeeklyCoach({
    commitWeeklyCoachAction: planner.commitWeeklyCoachAction,
    currentWeeklyCoachState: planner.currentWeeklyCoachState,
    dispatch: (action) => dispatchCoach("weekly", action),
    weeklySession: coachSessions.weekly,
  });
  const canvas = useCanvasCalendar({ isShown: workspaceView === "week", planner });
  useFocusKeeper();

  return (
    <main>
      <AppHeader
        onResetWeek={planner.resetWeeklyPlanner}
        onWorkspaceViewChange={showView}
        persistenceStatus={planner.persistenceStatus}
        showsSampleData={planner.isDemo || workspaceView === "courses"}
        workspaceView={workspaceView}
      />
      {workspaceView === "week" && planner.persistenceStatus === "outdated" && <OutdatedNotice shown="week" />}

      {workspaceView === "week" && (
        <LoadLensCoach
          isOpen={coach.coachOpen}
          onApplyProposal={coach.applyCoachProposal}
          onClose={coach.closeCoach}
          onDispatch={(action) => dispatchCoach("weekly", action)}
          onRequest={coach.requestWeeklyCoach}
          onUndo={coach.undoCoachChange}
          planner="weekly"
          session={coachSessions.weekly}
        />
      )}

      {workspaceView === "courses" ? (
        <CoursePlanner
          coachSession={coachSessions.courses}
          onCoachDispatch={(action) => dispatchCoach("courses", action)}
        />
      ) : !planner.ready ? (
        <OpeningWeek />
      ) : (
        <WeeklyPlanner
          calendarView={calendarView}
          canvas={canvas}
          coach={coach}
          onCalendarViewChange={setCalendarView}
          planner={planner}
        />
      )}
    </main>
  );
}
