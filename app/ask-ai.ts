import { AI_CONSENT_HEADER } from "@/lib/loadlens/ai-notice";
import { browserWaitMs, type AiRouteName } from "@/lib/loadlens/ai-time-budgets";
import { fetchJson } from "@/lib/loadlens/fetch-json";
import { agreedNotice, noticeToName } from "./agreed-notice";

const PATHS: Record<AiRouteName, string> = {
  coach: "/api/claude/coach",
  schedule: "/api/claude/plan-proposal",
  syllabus: "/api/claude/syllabus",
  taskDraft: "/api/claude/task-draft",
};

/** Looks like a route's own refusal of a request without consent, so that every feature can show it. */
const TURNED_OFF = {
  ok: false,
  body: {
    type: "error",
    code: "ai_consent_required",
    message: "You turned AI off, so LoadLens ended this request.",
    retryable: false,
  },
};

/**
 * Sends a student's data to a route that asks a model. Each request names the
 * notice that the student agreed to, and the route refuses one that does not.
 * It ends when `signal` aborts, and when the student turns AI off, here or in
 * another tab. The server then ends the model's work on it too.
 */
export async function askAi(route: AiRouteName, body: unknown, signal?: AbortSignal) {
  const notice = noticeToName();
  const turnedOff = new AbortController();
  const unsubscribe = agreedNotice.subscribe(() => {
    if (notice !== null && agreedNotice.read() === null) turnedOff.abort();
  });
  try {
    return await fetchJson(PATHS[route], {
      method: "POST",
      headers: { "content-type": "application/json", [AI_CONSENT_HEADER]: notice ?? "" },
      body: JSON.stringify(body),
    }, {
      signals: signal ? [signal, turnedOff.signal] : [turnedOff.signal],
      // A little longer than the server's whole time budget for the route, so the
      // browser never gives up on a request that the server still runs.
      timeoutMs: browserWaitMs(route),
    });
  } catch (error) {
    if (turnedOff.signal.aborted) return TURNED_OFF;
    throw error;
  } finally {
    unsubscribe();
  }
}
