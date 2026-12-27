import type { AccountState } from "./account.ts";
import type { AiProvider } from "./ai-notice.ts";
import { fetchJson } from "./fetch-json.ts";

/**
 * What a page asks the server when it opens. The page itself is the same for
 * everybody, so it learns here whose account is open and what this server can do.
 */
export type Opening = {
  account: AccountState;
  /** Who gets what a student sends to an AI: the provider that answers first, and then its fallback. */
  aiReceivers: AiProvider[];
};

/** The planners wait for the answer, so a request that hangs must fail. */
const REQUEST_TIMEOUT_MS = 10_000;

/** The server's answer, or null when none comes. */
export async function requestOpening(): Promise<Opening | null> {
  try {
    const { body, ok } = await fetchJson(
      "/api/opening",
      { cache: "no-store" },
      { signals: [], timeoutMs: REQUEST_TIMEOUT_MS },
    );
    return ok ? body as Opening : null;
  } catch {
    return null;
  }
}
