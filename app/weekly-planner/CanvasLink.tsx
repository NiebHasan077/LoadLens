import { useRef, useState } from "react";
import type { CanvasCalendar } from "@/lib/loadlens/canvas-link";

/**
 * Where a student connects their Canvas calendar. Once it is connected, the
 * field names only the school, because the rest of the link is a secret.
 */
export function CanvasLink({
  calendar,
  onDisconnect,
  onRead,
}: {
  calendar: CanvasCalendar | null;
  onDisconnect: () => void;
  onRead: (link: string) => void;
}) {
  const [link, setLink] = useState("");
  const fieldRef = useRef<HTMLInputElement>(null);

  function disconnect() {
    setLink("");
    onDisconnect();
    // The button goes away, and the field takes a new link.
    fieldRef.current?.focus();
  }

  return (
    <form
      className="canvas-link"
      onSubmit={(event) => {
        event.preventDefault();
        onRead(calendar?.url ?? link);
      }}
    >
      <label>
        Canvas calendar link
        <input
          autoComplete="off"
          onChange={(event) => setLink(event.target.value)}
          readOnly={calendar !== null}
          ref={fieldRef}
          spellCheck={false}
          value={calendar ? `${new URL(calendar.url).origin}/…` : link}
        />
      </label>
      <div className="canvas-link-actions">
        <button className="ghost-button" type="submit">{calendar ? "Check again" : "Connect"}</button>
        {calendar && <button className="ghost-button" onClick={disconnect} type="button">Disconnect</button>}
      </div>
      <p>
        {calendar
          ? "Only this browser keeps the link. LoadLens reads your Canvas calendar each time you open this window."
          : "In Canvas, open Calendar, then Calendar Feed, and copy the link. Anyone who has it can read your calendar, so only this browser keeps it. The LoadLens server fetches the calendar with it, and stores neither."}
      </p>
    </form>
  );
}
