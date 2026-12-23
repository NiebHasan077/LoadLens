import type { PersistenceStatus } from "@/lib/loadlens/persistence";

const persistenceLabels: Record<PersistenceStatus, string> = {
  loading: "Loading saved data…",
  saving: "Saving…",
  saved: "Changes saved",
  error: "Storage unavailable",
  "load-failed": "Saved week did not load. Changes are not saved; reload to try again.",
};

/**
 * The top bar: the LoadLens mark, the switch between the two planners, and,
 * for the week, whether its changes are saved and a way to start over.
 */
export function AppHeader({
  onResetWeek,
  onWorkspaceViewChange,
  persistenceStatus,
  showsSampleData,
  workspaceView,
}: {
  onResetWeek: () => void;
  onWorkspaceViewChange: (view: "week" | "courses") => void;
  persistenceStatus: PersistenceStatus;
  showsSampleData: boolean;
  workspaceView: "week" | "courses";
}) {
  return (
    <header className="topbar">
      <a className="brand" href="#top" aria-label="LoadLens home">
        <span className="brand-mark" aria-hidden="true">
          <span className="brand-lens">
            <i /><i /><i /><i />
          </span>
        </span>
        <span className="brand-wordmark"><span>Load</span><strong>Lens</strong></span>
      </a>
      <nav className="workspace-switcher" aria-label="Planner views">
        <button
          aria-pressed={workspaceView === "week"}
          className={workspaceView === "week" ? "active" : ""}
          onClick={() => onWorkspaceViewChange("week")}
          type="button"
        >
          Weekly planner
        </button>
        <button
          aria-pressed={workspaceView === "courses"}
          className={workspaceView === "courses" ? "active" : ""}
          onClick={() => onWorkspaceViewChange("courses")}
          type="button"
        >
          Course planner
        </button>
      </nav>
      <div className="topbar-actions">
        {workspaceView === "week" && (
          <>
            <span className={`storage-status ${persistenceStatus}`} role="status">
              <i /> {persistenceLabels[persistenceStatus]}
            </span>
            <button className="reset-data-button" onClick={onResetWeek} type="button">
              Reset weekly data
            </button>
          </>
        )}
        {showsSampleData && <span className="demo-badge"><i /> Sample data</span>}
      </div>
    </header>
  );
}
