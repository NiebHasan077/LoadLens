// The link to a student's Canvas calendar, which Canvas shows under Calendar,
// Calendar Feed. Whoever has it can read that calendar, so it is a secret.

/** A connected Canvas calendar, as the student's browser keeps it. */
export type CanvasCalendar = {
  url: string;
  /** What the student has decided about its items, as `decidedAfter` in calendar-import.ts returns it. */
  decided: string[];
};

export const NOT_CANVAS_LINK_MESSAGE =
  "This is not the link to a Canvas calendar. In Canvas, open Calendar, then Calendar Feed, and copy the link that ends in .ics.";

/** Where Canvas serves calendars, for a student, a course or a group. */
const FEED_PATH = /^\/feeds\/calendars\/[\w-]+\.ics$/;
/** A name on the internet, so neither an address nor a name that only one network knows. */
const PUBLIC_HOST = /^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/;

/**
 * The address that a Canvas link leads to, or null when the text is no such
 * link. It is always read over https, also when the link is for a calendar app.
 */
export function canvasFeedUrl(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text.trim().replace(/^(http|webcal):/i, "https:"));
  } catch {
    return null;
  }
  const { host, password, pathname, protocol, username } = url;
  // The host still has a port when that is not the one of https.
  return protocol === "https:" && !username && !password && PUBLIC_HOST.test(host) && FEED_PATH.test(pathname)
    ? `https://${host}${pathname}`
    : null;
}

/** Reads what the browser kept, or null when it holds no Canvas link. */
export function keptCanvasCalendar(text: string | null): CanvasCalendar | null {
  let kept: { decided?: unknown; url?: unknown } | null;
  try {
    kept = JSON.parse(text ?? "null") as typeof kept;
  } catch {
    return null;
  }
  const url = typeof kept?.url === "string" ? canvasFeedUrl(kept.url) : null;
  if (!url) return null;
  const decided: unknown[] = Array.isArray(kept?.decided) ? kept.decided : [];
  return { url, decided: decided.filter((decision) => typeof decision === "string") };
}
