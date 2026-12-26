import { useEffect, useRef } from "react";

/**
 * Says what the last change did, with a button that takes it back. It stays in
 * view, as the change can be anywhere in the week. When the change took away what
 * the student pressed for it, such as a block, the keyboard focus goes on from here.
 */
export function UndoNotice({
  onClose,
  onUndo,
  undo,
}: {
  onClose: () => void;
  onUndo: () => void;
  /** The change, as one object for as long as it is the last one. */
  undo: { message: string };
}) {
  const undoRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) undoRef.current?.focus();
  }, [undo]);
  return (
    <div className="bottom-notice">
      <p>{undo.message}</p>
      <div>
        <button className="ghost-button" onClick={onUndo} ref={undoRef} type="button">Undo</button>
        <button aria-label="Close this notice" className="editor-close" onClick={onClose} type="button">×</button>
      </div>
    </div>
  );
}
