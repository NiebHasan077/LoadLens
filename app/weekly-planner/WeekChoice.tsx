/** Switches between the current week and the one that the student plans before it starts. */
export function WeekChoice({
  isNextWeek,
  onNextWeek,
  onThisWeek,
}: {
  isNextWeek: boolean;
  onNextWeek: () => void;
  onThisWeek: () => void;
}) {
  return (
    <div aria-label="Week to plan" className="view-toggle week-choice" role="group">
      <button aria-pressed={!isNextWeek} className={isNextWeek ? "" : "active"} onClick={onThisWeek} type="button">
        This week
      </button>
      <button aria-pressed={isNextWeek} className={isNextWeek ? "active" : ""} onClick={onNextWeek} type="button">
        Next week
      </button>
    </div>
  );
}
