/** Gives a request up after `timeoutMs`, or when the caller's own signal in `init` aborts. */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const signal = init.signal
      ? AbortSignal.any([init.signal, controller.signal])
      : controller.signal;
    return await fetch(input, { ...init, signal });
  } finally {
    clearTimeout(timeout);
  }
}
