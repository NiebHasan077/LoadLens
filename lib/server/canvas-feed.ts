import {
  deleteCanvasLink,
  keepCanvasLink,
  markCanvasLinkUsed,
  readCanvasLink,
} from "../../db/canvas-links.ts";
import { storageFailure } from "../../db/storage-error.ts";
import { LARGEST_CALENDAR } from "../loadlens/calendar-file.ts";
import { canvasFeedUrl, NOT_CANVAS_LINK_MESSAGE } from "../loadlens/canvas-link.ts";
import type { LimitOptions } from "./ai-limits.ts";
import { limitRequestRate } from "./ai-rate-limit.ts";
import { canvasLinkKey, openLink, sealLink } from "./canvas-link-key.ts";
import { ownerOf, withOwnerCookies, type Owner } from "./owner.ts";
import { crossSiteRefusal, readBodyText, REQUEST_BODY_LIMITS } from "./request-guards.ts";
import { incomingRequestSignal } from "./request-signal.ts";

// Connects a student's Canvas calendar, and fetches it for their browser,
// because Canvas lets no page of another site read it. The calendar only passes
// through: the browser reads it, as it reads a file, and the 10 ms of CPU time
// that Workers Free gives a request would not be enough to do that here.
//
// The link is a secret (lib/loadlens/canvas-link.ts). It arrives once, in the
// body of a POST, since the URL of a request is logged. The database keeps it
// encrypted (canvas-link-key.ts), and no answer or log line holds it. It is
// followed only to a Canvas calendar, so nobody can use this route to reach
// anything else.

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

const COPY_AGAIN = "from Calendar, then Calendar Feed.";
const REFUSALS = {
  cannot_connect: [503, "LoadLens cannot connect a Canvas calendar here. Import a calendar file instead."],
  canvas_unavailable: [503, "Canvas did not answer. Try again in a minute."],
  kept_link_refused: [502, `Your link no longer leads to a Canvas calendar. Disconnect it, then copy the link again ${COPY_AGAIN}`],
  link_refused: [502, `Canvas did not accept this link. Copy it again ${COPY_AGAIN}`],
  not_a_calendar: [502, `What Canvas sent is not a calendar. Copy the link again ${COPY_AGAIN}`],
  not_canvas_link: [400, NOT_CANVAS_LINK_MESSAGE],
  not_connected: [404, `LoadLens no longer has the link to your Canvas calendar. Copy it again ${COPY_AGAIN}`],
  not_disconnected: [503, "LoadLens could not delete the link just now. Try again in a minute."],
  not_kept: [503, "LoadLens could not keep the link, so your calendar is not connected. Try again in a minute."],
  request_cancelled: [499, "The request was cancelled."],
  request_too_large: [413, "This link is too long to be one of Canvas."],
  storage_unavailable: [503, "LoadLens could not look up your Canvas link just now. Try again in a minute."],
} as const;
type RefusalCode = keyof typeof REFUSALS;

/** The options are for tests. */
type Options = Pick<LimitOptions, "env"> & { timeoutMs?: number };

function refuse(code: RefusalCode) {
  const [status, message] = REFUSALS[code];
  return Response.json(
    { type: "error", code, message, retryable: status === 503 && code !== "cannot_connect" },
    { status, headers: { "cache-control": "no-store" } },
  );
}

function logStorageFailure(subject: string, error: unknown) {
  const failure = storageFailure(subject, error);
  console.warn(failure.message, failure.details);
}

/** The link that this owner has connected, or null when there is none that opens. */
async function keptLink(ownerId: string, key: CryptoKey): Promise<string | null> {
  const sealed = await readCanvasLink(ownerId);
  const link = sealed && await openLink(sealed, ownerId, key);
  if (sealed && !link) {
    console.warn("A kept Canvas link does not open", { reason: "CANVAS_LINK_KEY has changed, or the row has" });
  }
  return link;
}

/** The link to connect, or null in a request for the calendar that is connected. */
function linkIn(body: string): string | null {
  try {
    const { link = null } = JSON.parse(body) as { link?: unknown };
    return link === null || typeof link === "string" ? link : "";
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

/** Whether this is the start of a calendar, and not of a page that asks the student to sign in. */
async function beginsAsCalendar(sent: ReadableStream<Uint8Array>) {
  const reader = sent.getReader();
  const decoder = new TextDecoder();
  let start = "";
  while (start.length < 100) {
    const { done, value } = await reader.read();
    if (done) break;
    start += decoder.decode(value, { stream: true });
  }
  // This waits for the end of the copy that goes to the browser, so nothing waits for it.
  void reader.cancel();
  return start.trimStart().startsWith("BEGIN:VCALENDAR");
}

/** The calendar behind a link, or the reason why there is none. */
async function fetchCalendar(
  url: string,
  student: AbortSignal,
  timeoutMs: number,
): Promise<ReadableStream<Uint8Array> | RefusalCode> {
  const failed = (details: { reason: string; status?: number }) => console.warn("Canvas calendar feed failed", details);
  try {
    const feed = await fetchFeed(url, AbortSignal.any([student, AbortSignal.timeout(timeoutMs)]));
    if (!feed) {
      failed({ reason: "redirect" });
      return "link_refused";
    }
    if (!feed.ok) {
      await feed.body?.cancel();
      failed({ reason: "status", status: feed.status });
      return feed.status === 429 || feed.status >= 500 ? "canvas_unavailable" : "link_refused";
    }
    if (feed.body) {
      const [start, calendar] = feed.body.pipeThrough(upToLargestCalendar()).tee();
      if (await beginsAsCalendar(start)) return calendar;
      void calendar.cancel();
    }
    failed({ reason: "no calendar" });
    return "not_a_calendar";
  } catch (error) {
    if (student.aborted) return "request_cancelled";
    // The message can name the link, so only the kind of error is logged.
    failed({ reason: error instanceof Error ? error.name : typeof error });
    return "canvas_unavailable";
  }
}

/**
 * Gives the link of one owner to another, unless that one has a link of their
 * own. It opens only for the owner it was sealed for, so it is sealed again.
 * Either way the first one has none after it, since nothing on the page would
 * tell the student of a second link.
 */
export async function moveCanvasLink(
  from: string,
  to: string,
  env: NonNullable<Options["env"]>,
): Promise<void> {
  const key = await canvasLinkKey(env);
  const link = key && await keptLink(from, key);
  if (!link) return;
  if (!await keptLink(to, key)) await keepCanvasLink(to, await sealLink(link, to, key));
  await deleteCanvasLink(from);
}

/** Answers whether a calendar can be connected here, and which school's calendar the student has connected. */
export async function handleCanvasState(request: Request, { env = process.env }: Options = {}): Promise<Response> {
  const key = await canvasLinkKey(env);
  try {
    // This never sets the owner cookie: the planner's own first request does so at the same time.
    const link = key && await keptLink((await ownerOf(request)).ownerId, key);
    return Response.json(
      { canConnect: key !== null, school: link && new URL(link).host },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    logStorageFailure("Canvas link check failed", error);
    return refuse("storage_unavailable");
  }
}

/**
 * Answers `{ link }` with the calendar behind the link, and keeps the link for
 * the next time. Without a link, it answers with the calendar that is connected.
 */
export async function handleCanvasFeedRequest(request: Request, options: Options = {}): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  const body = await readBodyText(request, REQUEST_BODY_LIMITS.canvasFeed);
  if (body === null) return refuse("request_too_large");
  const key = await canvasLinkKey(options.env ?? process.env);
  if (!key) return refuse("cannot_connect");

  const newLink = linkIn(body);
  let owner: Owner;
  let url: string | null;
  try {
    owner = await ownerOf(request);
    url = newLink === null ? await keptLink(owner.ownerId, key) : canvasFeedUrl(newLink);
  } catch (error) {
    logStorageFailure("Canvas link check failed", error);
    return refuse("storage_unavailable");
  }
  if (!url) return refuse(newLink === null ? "not_connected" : "not_canvas_link");

  const limited = await limitRequestRate(request, { env: options.env }, {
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

  const calendar = await fetchCalendar(url, incomingRequestSignal(request), options.timeoutMs ?? TIMEOUT_MS);
  if (typeof calendar === "string") {
    const isLinkRefused = calendar === "link_refused" || calendar === "not_a_calendar";
    return refuse(newLink === null && isLinkRefused ? "kept_link_refused" : calendar);
  }
  if (newLink === null) {
    await markCanvasLinkUsed(owner.ownerId).catch((error: unknown) => {
      logStorageFailure("Marking a Canvas link used failed", error);
    });
  } else {
    try {
      await keepCanvasLink(owner.ownerId, await sealLink(url, owner.ownerId, key));
    } catch (error) {
      void calendar.cancel();
      logStorageFailure("Keeping a Canvas link failed", error);
      return refuse("not_kept");
    }
  }
  return withOwnerCookies(new Response(calendar, {
    headers: {
      "cache-control": "no-store",
      "content-type": "text/calendar; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  }), owner);
}

/** Disconnects the student's calendar, which deletes its link. */
export async function handleCanvasDisconnect(request: Request): Promise<Response> {
  const crossSite = crossSiteRefusal(request);
  if (crossSite) return crossSite;
  try {
    await deleteCanvasLink((await ownerOf(request)).ownerId);
  } catch (error) {
    logStorageFailure("Deleting a Canvas link failed", error);
    return refuse("not_disconnected");
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
