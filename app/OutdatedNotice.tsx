/**
 * Says that a newer week or course draft is saved than this page shows, by
 * another tab or by another browser that is signed in to the same account. It
 * stays in view, because the change that is not saved can be anywhere on the
 * page.
 */
export function OutdatedNotice({ shown }: { shown: "week" | "draft" }) {
  return (
    <div className="bottom-notice outdated" role="alert">
      <p>This {shown} was changed in another tab or browser. Changes here are not saved.</p>
      <button className="primary-button" onClick={() => window.location.reload()} type="button">
        Load the newer {shown}
      </button>
    </div>
  );
}
