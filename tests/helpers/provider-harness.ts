// Shared test doubles for the AI provider. Tests observe what LoadLens puts on
// the wire and decide what comes back, so they hold whether the provider code
// calls `fetch` itself or goes through an SDK.

import { currentFetchResponder, setFetchResponder } from "./network-guard.ts";

const SERVER_SETTINGS = [
  "AI_PROVIDER",
  "AI_DAILY_REQUESTS_PER_OWNER",
  "AI_DAILY_REQUESTS_PER_ADDRESS",
  "AI_DAILY_REQUESTS_TOTAL",
  "AI_REQUESTS_PER_MINUTE_PER_ADDRESS",
  "AI_FALLBACK_PROVIDER",
  "OPENROUTER_API_KEY",
  "OPENROUTER_MODEL",
  "OPENROUTER_EFFORT",
  "OPENROUTER_COACH_MODEL",
  "OPENROUTER_COACH_EFFORT",
  "OPENROUTER_SITE_URL",
  "OPENROUTER_APP_NAME",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_MODEL",
  "ANTHROPIC_EFFORT",
  "ANTHROPIC_COACH_MODEL",
  "ANTHROPIC_COACH_EFFORT",
  "CANVAS_LINK_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
] as const;

type ServerSetting = (typeof SERVER_SETTINGS)[number];

/** Clears every setting of the server, applies `values`, and returns an undo. */
export function withEnvironment(values: Partial<Record<ServerSetting, string>>) {
  const previous = SERVER_SETTINGS.map((key) => [key, process.env[key]] as const);
  for (const key of SERVER_SETTINGS) delete process.env[key];
  Object.assign(process.env, values);
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

export type CapturedCall = {
  method: string;
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
  /** Whether the request goes on when the page that sent it closes. */
  keepalive: boolean;
  signal: AbortSignal | null;
};

type Responder = (call: CapturedCall, index: number) => Response | Promise<Response>;

/**
 * Answers every `fetch` with `responder`, records each call, and returns an
 * undo. It goes through the network guard, so code that kept a reference to
 * `fetch` before the stub was installed reaches the stub too.
 */
export function stubFetch(responder: Responder) {
  const previous = currentFetchResponder();
  const calls: CapturedCall[] = [];
  setFetchResponder(async (input, init) => {
    const request = input instanceof Request ? input : null;
    const rawBody = typeof init?.body === "string"
      ? init.body
      : request
        ? await request.clone().text()
        : "";
    const call: CapturedCall = {
      method: init?.method ?? request?.method ?? "GET",
      url: request ? request.url : String(input),
      headers: new Headers(init?.headers ?? request?.headers),
      body: rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {},
      keepalive: init?.keepalive ?? request?.keepalive ?? false,
      signal: init?.signal ?? request?.signal ?? null,
    };
    calls.push(call);
    return responder(call, calls.length - 1);
  });
  return {
    calls,
    restore() {
      setFetchResponder(previous);
    },
  };
}

/** What a request to Claude says about the student: its one text, or the texts of its blocks as one object. */
export function sentPayload({ body }: CapturedCall) {
  const [{ content }] = body.messages as Array<{ content: string | Array<{ text: string }> }>;
  const texts = typeof content === "string" ? [content] : content.map(({ text }) => text);
  return Object.assign({}, ...texts.map((text) => JSON.parse(text) as object)) as Record<string, unknown>;
}

/** A complete Messages API reply whose single text block is `output` as JSON. */
export function claudeReply(
  output: unknown,
  overrides: Record<string, unknown> = {},
) {
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-test",
    content: [{
      type: "text",
      text: typeof output === "string" ? output : JSON.stringify(output),
    }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
    ...overrides,
  }, { headers: { "request-id": "req_test" } });
}

/** A complete OpenRouter chat completion whose message is `output` as JSON. */
export function openRouterReply(
  output: unknown,
  overrides: Record<string, unknown> = {},
) {
  return Response.json({
    model: "openrouter-test",
    choices: [{
      finish_reason: "stop",
      message: { content: typeof output === "string" ? output : JSON.stringify(output) },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    ...overrides,
  });
}

/** A Messages API error reply in the documented error envelope. */
export function claudeError(status: number, type: string, message: string) {
  return Response.json(
    { type: "error", error: { type, message }, request_id: "req_test" },
    { status, headers: { "request-id": "req_test" } },
  );
}

/** Holds the model's answers back until `release`. */
export function holdBack() {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { held, release };
}

/** A `fetch` responder that never answers and rejects when the call is aborted. */
export function neverAnswers(call: CapturedCall) {
  return new Promise<Response>((_resolve, reject) => {
    const abort = () => reject(new DOMException("The operation was aborted.", "AbortError"));
    if (call.signal?.aborted) abort();
    else call.signal?.addEventListener("abort", abort, { once: true });
  });
}

const USAGE_LINE = /^\{"event":"(ai_call|ai_plan)"/;

/** Where the usage lines of a kind go while a test collects them. */
const collected = new Map<string, string[]>();

// The server writes a line for every model call and every AI plan. Those that no
// test collects would bury what a test run has to say, so they go nowhere.
const print = console.log;
console.log = (...values: unknown[]) => {
  const kind = USAGE_LINE.exec(String(values[0]))?.[1];
  if (kind) collected.get(kind)?.push(String(values[0]));
  else print(...values);
};

/** Collects the usage lines of one kind until its `restore` is called. */
export function captureUsageLog(event: "ai_call" | "ai_plan" = "ai_call") {
  const lines: string[] = [];
  collected.set(event, lines);
  return {
    lines,
    records: () => lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    restore() {
      collected.delete(event);
    },
  };
}
