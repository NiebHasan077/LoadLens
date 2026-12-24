// How long one AI request may take. The server and the browser both read
// these values, so the browser never gives up before the server has.

export type AiRouteName = "coach" | "taskDraft" | "syllabus" | "schedule";

/**
 * The one time budget of a request to each AI route, in milliseconds. Every
 * model call the request makes, with its retries, repair attempts and
 * fallback, is given only what is left of it.
 */
export const AI_REQUEST_BUDGET_MS: Record<AiRouteName, number> = {
  coach: 30_000,
  taskDraft: 30_000,
  // Up to 17 pages to read, and an answer that names each deadline.
  syllabus: 120_000,
  // A full week of placements, with up to two repair attempts.
  schedule: 120_000,
};

/** How long an AI plan should take at most. The usage log says of each one whether it did. */
export const AI_PLAN_TARGET_MS = 20_000;

/** Allowance for the network and the server's own work around the model calls. */
export const BROWSER_WAIT_MARGIN_MS = 5_000;

/** How long the browser waits for a route before it gives up. */
export function browserWaitMs(route: AiRouteName) {
  return AI_REQUEST_BUDGET_MS[route] + BROWSER_WAIT_MARGIN_MS;
}
