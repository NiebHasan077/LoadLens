// What the Weekly Planner shows before it has a week to plan: a notice while
// the saved week loads, and a card on a week that is still empty.

export function OpeningWeek() {
  return (
    <section aria-busy="true" className="page-shell" id="top">
      <h1>Is this week actually doable?</h1>
      <p className="intro-copy">Opening your week…</p>
    </section>
  );
}

export function EmptyWeekCard({
  onAddTask,
  onLoadDemoWeek,
}: {
  onAddTask: () => void;
  onLoadDemoWeek: () => void;
}) {
  return (
    <section aria-labelledby="empty-week-title" className="empty-week-card">
      <div>
        <span className="section-kicker">Your week is empty</span>
        <h2 id="empty-week-title">Add your first task, or look around first</h2>
        <p>
          Give a task its duration and deadline, and LoadLens finds the time for it. The demo week shows a sample student&apos;s classes, deadlines and plan.
        </p>
      </div>
      <div className="empty-week-actions">
        <button className="ghost-button" onClick={onLoadDemoWeek} type="button">
          Load demo week
        </button>
        <button className="primary-button" onClick={onAddTask} type="button">
          Add a task
        </button>
      </div>
    </section>
  );
}
