// What the planner asks the server about the student's Canvas calendar, which
// no page of another site can read itself (lib/server/canvas-feed.ts).

const ROUTE = "/api/canvas-feed";
const NOT_READ = "LoadLens could not fetch your calendar. Check your connection, then try again.";
const NOT_DISCONNECTED = "LoadLens could not disconnect your calendar. Check your connection, then try again.";

/** Whether a calendar can be connected, and the host of the school whose calendar is. */
export type CanvasConnection = { canConnect: boolean; school: string | null };

type Problem = { code?: string; message: string };

/** The text of a calendar, or what to tell the student when there is none. */
export type CanvasAnswer = { text: string } | Problem;

async function problemIn(response: Response, fallback: string): Promise<Problem> {
  const { code, message = fallback } = await response.json() as Partial<Problem>;
  return { code, message };
}

export async function requestConnection(): Promise<CanvasConnection> {
  try {
    const response = await fetch(ROUTE, { cache: "no-store" });
    if (response.ok) return await response.json() as CanvasConnection;
  } catch {
    // As below.
  }
  // The student can still try to connect a calendar, and then learns what is wrong.
  return { canConnect: true, school: null };
}

/** Asks for the calendar behind a new link, which connects it, or else for the one that is connected. */
export async function requestCalendar(link: string | null): Promise<CanvasAnswer> {
  try {
    const response = await fetch(ROUTE, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(link === null ? {} : { link }),
    });
    return response.ok ? { text: await response.text() } : await problemIn(response, NOT_READ);
  } catch {
    return { message: NOT_READ };
  }
}

/** Asks the server to delete the link. Returns what to tell the student when it is still there. */
export async function requestDisconnect(): Promise<Problem | null> {
  try {
    const response = await fetch(ROUTE, { method: "DELETE" });
    return response.ok ? null : await problemIn(response, NOT_DISCONNECTED);
  } catch {
    return { message: NOT_DISCONNECTED };
  }
}
