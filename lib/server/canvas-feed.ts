import { LARGEST_CALENDAR } from "../loadlens/calendar-file.ts";
import { canvasFeedUrl, NOT_CANVAS_LINK_MESSAGE } from "../loadlens/canvas-link.ts";
import type { LimitOptions } from "./ai-limits.ts";
import { limitRequestRate } from "./ai-rate-limit.ts";
import { crossSiteRefusal, readBodyText, REQUEST_BODY_LIMITS } from "./request-guards.ts";
import { incomingRequestSignal } from "./request-signal.ts";

// Fetches a student's Canvas calendar for their browser, because Canvas lets
// no page of another site read it. The calendar only passes through: the
// browser reads it, as it reads a file, and the 10 ms of CPU time that Workers
// Free gives a request would not be enough to do that here.
//
// The link is a secret (lib/loadlens/canvas-link.ts). It arrives in the body of
// a POST, since the URL of a request is logged, and nothing here stores,
// repeats or logs it. It is followed only to a Canvas calendar, so nobody can
// use this route to reach anything else.

/** Canvas can take several seconds to gather the calendar of a busy student. */
const TIMEOUT_MS = 20_000;
const MOST_REDIRECTS = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/**
 * Canvas refuses API clients that do not name themselves, and recommends an
 * address to write to as well. That would be the owner's, so it is left out.
 */
const USER_AGENT = "calendar-import/1.0";

/** Many students can share the address of their campus, and a request here costs no money. */
export const FEED_REQUESTS_PER_MINUTE = 30;

const REFUSALS = {
  canvas_unavailable: [503, "Canvas did not answer. Try again in a minute."],
  link_refused: [502, "Canvas did not accept this link. Copy it again from Calendar, then Calendar Feed."],
  not_canvas_link: [400, NOT_CANVAS_LINK_MESSAGE],
  request_cancelled: [499, "The request was cancelled."],
  request_too_large: [413, "This link is too long to be one of Canvas."],
} as const;

function refuse(code: keyof typeof REFUSALS) {
  const [status, message] = REFUSALS[code];
  return Response.json(
    { type: "error", code, message, retryable: code === "canvas_unavailable" },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function linkIn(body: string): string {
  try {
    const { link } = JSON.parse(body) as { link?: unknown };
    return typeof link === "string" ? link : "";
  } catch {
    return "";
  }
}

/** What Canvas answers, or null when it leads somewhere else than to a calendar. */
async function fetchFeed(url: string, signal: AbortSignal): Promise<Response | null> {
  let next: string | null = url;
  for (let request = 0; next && request <= MOST_REDIRECTS; request += 1) {
    const response: Response = await fetch(next, {
      cache: "no-store",
      headers: { accept: "text/calendar", "user-agent": USER_AGENT },
      redirect: "manual",
      signal,
    });
    if (!REDIRECTS.has(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location") ?? "";
    next = canvasFeedUrl(location.startsWith("/") ? new URL(location, next).href : location);
  }
  return null;
}

/** Passes on what it is given, and breaks off when that is larger than any student's calendar. */
function upToLargestCalendar() {
  let size = 0;
  return new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > LARGEST_CALENDAR) controller.error(new Error("The calendar is too large"));
      else controller.enqueue(chunk);
    },
  });
}

/** Answers `{ link }` with the calendar behind it. The options are for tests. */
export async function handleCanvasFeedRequest(
  request: Request,
  options: LimitOptions & { timeoutMs?: number } = {},
): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  const body = await readBodyText(request, REQUEST_BODY_LIMITS.canvasFeed);
  if (body === null) return refuse("request_too_large");
  const url = canvasFeedUrl(linkIn(body));
  if (!url) return refuse("not_canvas_link");

  const limited = await limitRequestRate(request, options, {
    kind: "calendar",
    name: "Calendar rate limit",
    perMinute: FEED_REQUESTS_PER_MINUTE,
    refusal: "Too many calendars were fetched from this network just now. Try again within a minute.",
    unavailable: {
      code: "limit_unavailable",
      message: "LoadLens could not fetch your calendar just now. Try again in a minute.",
    },
  });
  if (limited) return limited;

  const failed = (details: { reason: string; status?: number }) => console.warn("Canvas calendar feed failed", details);
  const student = incomingRequestSignal(request);
  try {
    const feed = await fetchFeed(url, AbortSignal.any([student, AbortSignal.timeout(options.timeoutMs ?? TIMEOUT_MS)]));
    if (!feed) {
      failed({ reason: "redirect" });
      return refuse("link_refused");
    }
    if (!feed.ok) {
      await feed.body?.cancel();
      failed({ reason: "status", status: feed.status });
      return refuse(feed.status === 429 || feed.status >= 500 ? "canvas_unavailable" : "link_refused");
    }
    return new Response(feed.body?.pipeThrough(upToLargestCalendar()), {
      headers: {
        "cache-control": "no-store",
        "content-type": "text/calendar; charset=utf-8",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    if (student.aborted) return refuse("request_cancelled");
    // The message can name the link, so only the kind of error is logged.
    failed({ reason: error instanceof Error ? error.name : typeof error });
    return refuse("canvas_unavailable");
  }
}
