import { useRef, useState } from "react";

/**
 * Where a student connects their Canvas calendar. Once it is connected, the
 * field names only the school, because the rest of the link is a secret.
 */
export function CanvasLink({
  onCheckAgain,
  onConnect,
  onDisconnect,
  school,
}: {
  onCheckAgain: () => void;
  onConnect: (link: string) => void;
  /** Says whether the calendar is disconnected now. */
  onDisconnect: () => Promise<boolean>;
  /** The host of the school whose calendar is connected. */
  school: string | null;
}) {
  const [link, setLink] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null);

  async function disconnect() {
    if (!await onDisconnect()) return;
    setLink("");
    // The button goes away, and the field takes a new link.
    fieldRef.current?.focus();
  }

  return (
    <form
      className="canvas-link"
      onSubmit={(event) => {
        event.preventDefault();
        if (school) onCheckAgain();
        else onConnect(link);
      }}
    >
      <label>
        Canvas calendar link
        <input
          autoComplete="off"
          onChange={(event) => setLink(event.target.value)}
          readOnly={school !== null}
          ref={fieldRef}
          spellCheck={false}
          value={school ? `https://${school}/…` : link}
        />
      </label>
      <div className="canvas-link-actions">
        <button className="ghost-button" type="submit">{school ? "Check again" : "Connect"}</button>
        {school && <button className="ghost-button" onClick={disconnect} type="button">Disconnect</button>}
      </div>
      <p>
        {school
          ? "LoadLens keeps your link encrypted. It reads your Canvas calendar when you open this window, and once a day when you open your planner. Disconnect deletes the link."
          : "In Canvas, open Calendar, then Calendar Feed, and copy the link. Anyone who has it can read your calendar, so LoadLens keeps it encrypted and never shows it again. Once a day, when you open your planner, LoadLens looks for changes."}
      </p>
    </form>
  );
}
