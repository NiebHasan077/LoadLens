import { AI_CONSENT_HEADER } from "@/lib/loadlens/ai-notice";
import { browserWaitMs, type AiRouteName } from "@/lib/loadlens/ai-time-budgets";
import { fetchWithTimeout } from "@/lib/loadlens/fetch-with-timeout";
import { agreedNotice } from "./agreed-notice";

const PATHS: Record<AiRouteName, string> = {
  coach: "/api/claude/coach",
  schedule: "/api/claude/plan-proposal",
  syllabus: "/api/claude/syllabus",
  taskDraft: "/api/claude/task-draft",
};

/**
 * Sends a student's data to a route that asks a model. Each request names the
 * notice that the student agreed to, and the route refuses one that does not.
 * When `signal` aborts, the server ends the model's work on the request too.
 */
export function askAi(route: AiRouteName, body: unknown, signal?: AbortSignal) {
  // The browser waits a little longer than the server's whole time budget for
  // the route, so it never gives up on a request that the server still runs.
  return fetchWithTimeout(PATHS[route], {
    method: "POST",
    headers: { "content-type": "application/json", [AI_CONSENT_HEADER]: agreedNotice.read() ?? "" },
    body: JSON.stringify(body),
    signal,
  }, browserWaitMs(route));
}
