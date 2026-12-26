import { useId, useLayoutEffect, useRef, type ReactNode } from "react";

/**
 * A dialog over the page, with its heading and a close button above what it
 * holds. It is the browser's own modal dialog, which keeps the keyboard focus
 * inside, and gives it back to where it came from when the dialog goes away.
 *
 * It opens with the focus on itself, so a phone does not cover it with a
 * keyboard. `startsInFirstField` is for a form that has to be filled in.
 */
export function Dialog({
  children,
  className = "",
  closeLabel,
  description,
  kicker,
  onClose,
  startsInFirstField = false,
  title,
}: {
  children: ReactNode;
  className?: string;
  closeLabel: string;
  description: ReactNode;
  kicker: string;
  onClose: () => void;
  startsInFirstField?: boolean;
  title: string;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    const firstField = startsInFirstField
      ? dialog.querySelector<HTMLElement>("input, select, textarea")
      : null;
    (firstField ?? panelRef.current)?.focus();
    // Closing it before it leaves the page is what gives the focus back.
    return () => dialog.close();
  }, [startsInFirstField]);

  return (
    <dialog
      aria-labelledby={titleId}
      className="editor-backdrop"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      ref={dialogRef}
    >
      <section className={`calendar-editor ${className}`.trim()} ref={panelRef} tabIndex={-1}>
        <div className="calendar-editor-heading">
          <div>
            <span className="section-kicker">{kicker}</span>
            <h2 id={titleId}>{title}</h2>
          </div>
          <button aria-label={closeLabel} className="editor-close" onClick={onClose} type="button">×</button>
        </div>
        <p className="editor-description">{description}</p>
        {children}
      </section>
    </dialog>
  );
}
