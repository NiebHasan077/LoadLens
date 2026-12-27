import { jsonResponse } from "./json-response.ts";

// Checks a route makes on a request before it does any work (H9).

/**
 * The most bytes each route reads of a request body. Measured with the demo
 * data (42 fixed events, 5 tasks) and with the same week copied three and four
 * times over, which is far busier than a student's real week:
 *
 * - Coach: 16 KB for the demo week, 38 KB with the longest chat the Coach
 *   accepts (20 messages of 1,000 characters), 76 KB for the triple week with
 *   that chat, 103 KB when a hundred deadlines of a calendar wait for an estimate
 *   too, and 139 KB when that week holds the 100 tasks that it can hold.
 * - Schedule: 17 KB for the demo week, 58 KB for the quadruple week, and 115 KB
 *   when all is full: 100 tasks and the longest wishes and titles in Chinese
 *   (92 KB in English), with the plan on screen and the one to differ from.
 * - Task draft: at most 1,000 characters of text (4 KB in the widest UTF-8)
 *   and a small planning context.
 * - Syllabus: at most 50,000 characters of text (150 KB in Chinese or Hindi,
 *   whose characters take three bytes, and more for each line break).
 * - Planner state: 8 KB for the demo week, 12 KB with next week planned, and
 *   588 KB when all is full: two weeks of 100 tasks with an AI plan and the
 *   local plan it took the place of, what came along from the week before and
 *   the work that counts as done in it, 100 deadlines without an estimate and
 *   500 decisions about a Canvas calendar, with the longest titles and wishes, in
 *   Chinese (464 KB in English). tests/fullest-week.test.ts builds it. Saving
 *   gets the most room, because a refused save loses the student's work.
 * - Planner reset: under 300 bytes, which only name the plan it deletes.
 * - Canvas feed: a link of about 100 characters.
 * - Account: a form with the names of an action and a planner.
 */
export const REQUEST_BODY_LIMITS = {
  coach: 160_000,
  schedule: 120_000,
  taskDraft: 8_000,
  syllabus: 200_000,
  plannerState: 600_000,
  plannerReset: 1_000,
  canvasFeed: 1_000,
  account: 1_000,
} as const;

/**
 * A refusal for a request a browser sent from another site, or null.
 * Browsers send Origin with every POST, so a different one means another page
 * is making a visitor's browser call LoadLens, and each such call would spend
 * the AI budget. A request without Origin does not come from a browser page,
 * and could send any Origin it liked, so it is left to the other limits.
 */
export function crossSiteRefusal(request: Request): Response | null {
  const origin = request.headers.get("origin");
  if (origin === null || origin === new URL(request.url).origin) return null;
  return refusal(403, {
    code: "cross_site_request",
    message: "This request did not come from LoadLens, so it was refused.",
    retryable: false,
  });
}

/** An answer that says why a request gets no other. */
export function refusal(status: number, body: { code: string; message: string; retryable: boolean }) {
  return jsonResponse({ type: "error", ...body }, status);
}

/**
 * The request body as text, or the refusal to answer with. It refuses a body
 * larger than `maxBytes`, in the words of `tooLarge`, and one that breaks off on
 * its way. It stops reading at the limit, whatever Content-Length says, so an
 * oversized body costs no more than the limit to refuse.
 */
export async function readBodyText(
  request: Request,
  maxBytes: number,
  tooLarge: string,
): Promise<string | Response> {
  const refuseSize = () =>
    refusal(413, { code: "request_too_large", message: tooLarge, retryable: false });
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return refuseSize();
  if (!request.body) return "";

  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return refuseSize();
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // Mostly the browser has gone away, and nobody reads this answer.
    return refusal(400, {
      code: "request_incomplete",
      message: "The request did not arrive in full. Try again.",
      retryable: true,
    });
  }
}
