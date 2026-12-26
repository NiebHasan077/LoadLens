// The link to a student's Canvas calendar, which Canvas shows under Calendar,
// Calendar Feed. Whoever has it can read that calendar, so it is a secret.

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
