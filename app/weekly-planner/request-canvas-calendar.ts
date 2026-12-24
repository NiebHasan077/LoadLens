const NO_ANSWER_MESSAGE =
  "LoadLens could not fetch your calendar. Check your connection, then try again.";

/** The text of a calendar, or what to tell the student when there is none. */
export type CanvasAnswer = { text: string } | { message: string };

/** Asks the server for the calendar behind a Canvas link, which no page of another site can read itself. */
export async function requestCanvasCalendar(link: string, signal: AbortSignal): Promise<CanvasAnswer> {
  try {
    const response = await fetch("/api/canvas-feed", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ link }),
      signal,
    });
    if (response.ok) return { text: await response.text() };
    const { message } = await response.json() as { message?: string };
    return { message: message ?? NO_ANSWER_MESSAGE };
  } catch {
    return { message: NO_ANSWER_MESSAGE };
  }
}
