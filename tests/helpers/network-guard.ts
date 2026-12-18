// The only `fetch` a test process has (H16). It answers through the responder
// a test installs, which `stubFetch` in `provider-harness.ts` does, and refuses
// every call when none is installed, so no test can reach the network.
//
// It is installed when this module loads. The test scripts preload it with
// `--import`, and the provider harness imports it too, so it is in place
// before any server code keeps a reference to `fetch`. vinext keeps the
// `fetch` it finds when the worker loads and wraps it on the first request;
// with this guard in place, that wrapper ends here as well.

export type FetchResponder = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

let responder: FetchResponder | null = null;

async function guardedFetch(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  if (responder) return responder(input, init);
  const url = input instanceof Request ? input.url : String(input);
  throw new Error(
    `Network access is blocked in tests (${url}). Stub the provider with stubFetch first.`,
  );
}

globalThis.fetch = guardedFetch;

/** The responder that answers `fetch` now, or null when calls are refused. */
export function currentFetchResponder(): FetchResponder | null {
  return responder;
}

/** Makes `responder` answer every `fetch`; null refuses every call again. */
export function setFetchResponder(next: FetchResponder | null): void {
  responder = next;
}
