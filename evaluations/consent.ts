import { AI_CONSENT_HEADER, aiNoticeId, type AiProvider } from "../lib/loadlens/ai-notice.ts";

/**
 * What an evaluation adds to its requests to a running server. It sends weeks
 * that nobody lives, so it agrees to the AI Notice by itself.
 * LOADLENS_EVAL_RECEIVERS names that server's providers, for example
 * "claude,openrouter" for one with a fallback.
 */
export function evaluationConsent() {
  const receivers = (process.env.LOADLENS_EVAL_RECEIVERS ?? "claude").split(",") as AiProvider[];
  return { [AI_CONSENT_HEADER]: aiNoticeId(receivers) ?? "" };
}
