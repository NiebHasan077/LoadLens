/**
 * Fetches a JSON answer. Gives the request up when one of `signals` aborts, or
 * after `timeoutMs`, which holds until the whole answer is here.
 */
export async function fetchJson(
  input: RequestInfo | URL,
  init: RequestInit,
  { signals, timeoutMs }: { signals: readonly AbortSignal[]; timeoutMs: number },
): Promise<{ body: unknown; ok: boolean }> {
  const controller = new AbortController();
  const giveUp = () => controller.abort();
  const timer = setTimeout(giveUp, timeoutMs);
  // `AbortSignal.any` would do this too, but Safari has it only since 17.4.
  for (const signal of signals) {
    if (signal.aborted) giveUp();
    signal.addEventListener("abort", giveUp);
  }
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    return { body: await response.json(), ok: response.ok };
  } finally {
    clearTimeout(timer);
    for (const signal of signals) signal.removeEventListener("abort", giveUp);
  }
}
