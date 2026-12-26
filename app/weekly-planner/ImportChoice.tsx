import type { ReactNode } from "react";

/** One thing that an import offers, with the tick that takes it into the week and what to know before. */
export function ImportChoice({
  children,
  isTaken,
  note,
  onChange,
  title,
}: {
  children: ReactNode;
  isTaken: boolean;
  note: string | null;
  onChange: (isTaken: boolean) => void;
  title: string;
}) {
  return (
    <label className="import-choice">
      <input checked={isTaken} onChange={(event) => onChange(event.target.checked)} type="checkbox" />
      <span>
        <strong>{title}</strong>
        <span>{children}</span>
        {note && <span className="import-note">{note}</span>}
      </span>
    </label>
  );
}
