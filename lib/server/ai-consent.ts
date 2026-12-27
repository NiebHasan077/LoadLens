import { AI_CONSENT_HEADER, aiNoticeId, type AiProvider } from "../loadlens/ai-notice.ts";

/**
 * The refusal of a request whose student has not agreed to the notice for these
 * receivers, or null. The page asks before it sends anything, so this meets a
 * page that is older than the notice, or one that could not learn who uses it.
 */
export function consentRefusal(request: Request, receivers: readonly AiProvider[]): Response | null {
  if (request.headers.get(AI_CONSENT_HEADER) === aiNoticeId(receivers)) return null;
  return Response.json(
    {
      type: "error",
      code: "ai_consent_required",
      message: "LoadLens sent nothing to the AI, because it first has to show you what it sends. Reload the page, then try again.",
      retryable: false,
    },
    { status: 403, headers: { "cache-control": "no-store" } },
  );
}
