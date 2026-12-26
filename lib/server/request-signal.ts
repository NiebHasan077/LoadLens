import { AsyncLocalStorage } from "node:async_hooks";

// Routes stop their model calls when the browser's request is cancelled
// (H3). vinext hands each route a copy of the request the worker received,
// made with `Request.clone()`. In Node 22 (undici 6.29.1) such a copy stops
// following the original's abort signal after a garbage collection, so the
// worker keeps the request it received here, and routes read its signal.
// Holding the request, not only its signal, keeps the link from the caller's
// abort to that signal alive while the route works.

const received = new AsyncLocalStorage<Request>();

/** Runs `handle` with `request` as the request the worker received. */
export function runWithIncomingRequest<T>(request: Request, handle: () => T): T {
  return received.run(request, handle);
}

/** The request the worker received, for the page, which vinext hands none. */
export function incomingRequest(): Request {
  const request = received.getStore();
  if (!request) throw new Error("The worker is not answering a request.");
  return request;
}

/**
 * The signal that aborts when the caller cancels: the one on the request the
 * worker received, or `request.signal` when the route runs without the worker,
 * as in unit tests.
 */
export function incomingRequestSignal(request: Request): AbortSignal {
  return received.getStore()?.signal ?? request.signal;
}
