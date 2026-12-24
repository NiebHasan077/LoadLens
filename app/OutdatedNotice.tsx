/**
 * Says that another tab has saved a newer week or course draft than this page
 * shows. It stays in view, because the change that is not saved can be
 * anywhere on the page.
 */
export function OutdatedNotice({ shown }: { shown: "week" | "draft" }) {
  return (
    <div className="outdated-notice" role="alert">
      <p>This {shown} was changed in another tab. Changes here are not saved.</p>
      <button className="primary-button" onClick={() => window.location.reload()} type="button">
        Load the newer {shown}
      </button>
    </div>
  );
}
