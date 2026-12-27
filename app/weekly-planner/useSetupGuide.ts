import { useEffect } from "react";
import { repeatsWeekly } from "@/lib/loadlens/new-week";
import type { WorkRhythm } from "@/lib/loadlens/types";
import { eventsWithCancelled } from "@/lib/loadlens/week-events";
import { browserValue, useBrowserValue } from "../browser-value";
import type { WeeklyPlannerState } from "./useWeeklyPlanner";

/** The Monday of the week that the guide is open in, and after it "rhythm" once the student has chosen theirs. */
export const openGuide = browserValue("loadlens-guide");

/**
 * The guide through a week that holds nothing yet. An empty week opens it, and
 * it stays until the student closes it, loads a copy or begins another week.
 * A week does not say that it was empty once, so the browser remembers it.
 */
export function useSetupGuide(planner: WeeklyPlannerState, isCanvasConnected: boolean) {
  const [openIn, rhythmChosen] = useBrowserValue(openGuide)?.split(" ") ?? [];
  const [monday] = planner.week.dates;
  const isBegun = openIn === monday;
  const isCurrentWeek = !planner.isDemo && !planner.isNextWeek;
  const isEmpty = isCurrentWeek && planner.isEmpty;

  useEffect(() => {
    if (isEmpty && !isBegun) openGuide.keep(monday);
  }, [isBegun, isEmpty, monday]);

  const { current } = planner.importTarget;
  const { drafts, tasks } = current;
  // A class that is cancelled this week was added all the same.
  const events = eventsWithCancelled(current);
  const { workRhythm } = planner.settings;
  // Every week starts as flexible, which a student can choose as well.
  const rhythm = workRhythm !== "flexible" || (isBegun && rhythmChosen) ? workRhythm : null;

  return {
    chooseRhythm(chosen: WorkRhythm) {
      if (isBegun) openGuide.keep(`${monday} rhythm`);
      if (chosen !== workRhythm) planner.changeWorkRhythm(chosen);
    },
    close: () => openGuide.keep(null),
    done: {
      calendar: isCanvasConnected
        || [...events, ...drafts, ...tasks].some(({ source }) => source.kind === "calendar"),
      classes: events.some(repeatsWeekly),
      rhythm: rhythm !== null,
      work: tasks.length > 0,
    },
    isOpen: isEmpty || (isCurrentWeek && isBegun),
    /** What the student has chosen, or null for one who has not. */
    rhythm,
  };
}

export type SetupGuideState = ReturnType<typeof useSetupGuide>;
