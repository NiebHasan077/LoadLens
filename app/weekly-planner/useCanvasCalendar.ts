import { useEffect, useEffectEvent, useState } from "react";
import { offersIn } from "@/lib/loadlens/calendar-import";
import { localDate } from "@/lib/loadlens/zoned-time";
import {
  requestCalendar,
  requestConnection,
  requestDisconnect,
  type CanvasAnswer,
  type CanvasConnection,
} from "./canvas-requests";
import type { WeeklyPlannerState } from "./useWeeklyPlanner";

/** What a look at the calendar has found, or that its link leads to no calendar any more. */
export type CanvasNews =
  | { kind: "entries"; text: string; titles: string[] }
  | { kind: "refused" };

// The day and the week of the last look whose result the student knows. The browser keeps it.
const STORAGE_KEY = "loadlens-canvas-looked";

function lastLook() {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function rememberLook(look: string) {
  try {
    localStorage.setItem(STORAGE_KEY, look);
  } catch {
    // This browser keeps nothing for the site, so each visit looks.
  }
}

/**
 * The student's Canvas calendar. The server keeps the link to it, encrypted, and
 * reads the calendar with it, so this page only knows which school it is of.
 *
 * Once a day the planner looks for changes by itself, while the student's own
 * current week is on screen. What it finds is news until the student opens the
 * import or sends it away, and until then every visit looks again.
 */
export function useCanvasCalendar({ isShown, planner }: { isShown: boolean; planner: WeeklyPlannerState }) {
  const [connection, setConnection] = useState<CanvasConnection>({ canConnect: false, school: null });
  const [found, setFound] = useState<{ look: string; news: CanvasNews } | null>(null);
  const { importTarget, isDemo, isNextWeek, isOver, nextSlot, persistenceStatus, ready, settings } = planner;
  // The quarter hour before the next slot is the one that runs now.
  const look = `${localDate(nextSlot - 1, settings.timezone)} ${settings.horizonStartAt}`;
  const canLook = isShown && connection.school !== null && ready && !isDemo && !isNextWeek && !isOver
    && persistenceStatus !== "load-failed" && persistenceStatus !== "outdated";

  useEffect(() => {
    let isCurrent = true;
    void requestConnection().then((answer) => {
      if (isCurrent) setConnection(answer);
    });
    return () => {
      isCurrent = false;
    };
  }, []);

  function forgetSchool() {
    setConnection(({ canConnect }) => ({ canConnect, school: null }));
  }

  const isLookDue = useEffectEvent(() => lastLook() !== look && found?.look !== look);

  const showResult = useEffectEvent((answer: CanvasAnswer) => {
    // The student may have read the calendar themselves in the meantime.
    if (!isLookDue()) return;
    if ("text" in answer) {
      const offers = offersIn(answer.text, true, importTarget, Date.now())?.offers ?? [];
      const titles = offers.filter(({ isSuggested }) => isSuggested).map(({ title }) => title);
      if (titles.length > 0) setFound({ look, news: { kind: "entries", text: answer.text, titles } });
      else rememberLook(look);
    } else if (answer.code === "kept_link_refused") {
      setFound({ look, news: { kind: "refused" } });
    } else if (answer.code === "not_connected") {
      forgetSchool();
    }
  });

  useEffect(() => {
    if (!canLook || !isLookDue()) return;
    let isCurrent = true;
    void requestCalendar(null).then((answer) => {
      if (isCurrent) showResult(answer);
    });
    return () => {
      isCurrent = false;
    };
  }, [canLook, look]);

  /** For a student who knows what the calendar holds for the week on screen. */
  function endNews() {
    // The planner looks for the current week, which the next one says nothing about.
    if (isNextWeek) return;
    rememberLook(look);
    setFound(null);
  }

  /** Reads the calendar behind a new link, which connects it, or else the one that is connected. */
  async function read(url: string | null): Promise<CanvasAnswer> {
    const answer = await requestCalendar(url);
    if (!("text" in answer)) {
      if (answer.code === "not_connected") forgetSchool();
    } else if (url) {
      setConnection({ canConnect: true, school: new URL(url).host });
    }
    return answer;
  }

  /** Deletes the link. Returns what to tell the student when it is still there. */
  async function disconnect(): Promise<string | null> {
    const problem = await requestDisconnect();
    if (problem) return problem.message;
    forgetSchool();
    setFound(null);
    return null;
  }

  return {
    ...connection,
    disconnect,
    endNews,
    news: !isOver && found?.look === look ? found.news : null,
    read,
  };
}

export type CanvasCalendar = ReturnType<typeof useCanvasCalendar>;
