// Runs the built worker behind a local HTTP server and opens it in Chromium,
// so a test can click through the real screens. Run `pnpm build` first.
//
// Static files come from dist/client before the worker sees the request, as
// Cloudflare serves assets first. Everything else goes to the worker with an
// in-memory D1, a fresh one unless the test passes its own. The page may
// reach only this server, and the worker's
// own outgoing calls still meet the network guard, so a test that lets the
// page ask for AI stubs the provider with stubFetch.

import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname } from "node:path";
import { mock } from "node:test";
import { chromium, type Browser, type Page } from "playwright";
import { aiNoticeId } from "../../lib/loadlens/ai-notice.ts";
import { aiReceivers } from "../../lib/server/ai-provider.ts";
import { createFakeD1 } from "./fake-d1.ts";

const CLIENT_ROOT = new URL("../../dist/client/", import.meta.url);
const WORKER_URL = new URL("../../dist/server/index.js", import.meta.url);

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

type Worker = {
  fetch(request: Request, env: unknown, context: unknown): Promise<Response>;
};

/** A request the page sent to the worker. Static files are left out. */
export type SeenRequest = { method: string; path: string; body: string };

export type OpenApp = {
  page: Page;
  /** Every request the page sent to the worker so far, oldest first. */
  requests: SeenRequest[];
  /** Uncaught errors in the page, and failures of the server itself. */
  errors: string[];
  /**
   * Resolves once the server has answered every request and seen no new one
   * for `quietMs` since the call, so a request the page would send on its own
   * has arrived. The planners save 350 ms after a change, so the default
   * waits longer than that.
   * The page's own network events cannot tell: a fetch whose body the page
   * never reads stays open there.
   */
  idle(quietMs?: number): Promise<void>;
  /** Sets the time of the page and the server, which then stands still while timers run on. */
  setTime(now: string): Promise<void>;
  /** Opens the app in another tab of the same browser. `page` is the first one. */
  openTab(): Promise<Page>;
  close(): Promise<void>;
};

async function staticFile(pathname: string) {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const file = new URL(`.${decoded}`, CLIENT_ROOT);
  if (!file.href.startsWith(CLIENT_ROOT.href) || file.href === CLIENT_ROOT.href) return null;
  try {
    if (!(await stat(file)).isFile()) return null;
  } catch {
    return null;
  }
  return {
    body: await readFile(file),
    type: CONTENT_TYPES[extname(file.pathname)] ?? "application/octet-stream",
  };
}

async function bodyOf(message: IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const chunk of message) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function headersOf(message: IncomingMessage) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(message.headers)) {
    if (Array.isArray(value)) for (const item of value) headers.append(name, item);
    else if (value !== undefined) headers.set(name, value);
  }
  // On Cloudflare every request carries its client address.
  headers.set("cf-connecting-ip", "127.0.0.1");
  return headers;
}

async function send(response: Response, out: ServerResponse) {
  const body = Buffer.from(await response.arrayBuffer());
  const headers: Record<string, string | string[]> = {};
  response.headers.forEach((value, name) => {
    if (name !== "set-cookie" && name !== "content-length") headers[name] = value;
  });
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) headers["set-cookie"] = cookies;
  headers["content-length"] = String(body.length);
  out.writeHead(response.status, headers);
  out.end(body);
}

/**
 * Starts the built app and opens its planner in a new Chromium page, then
 * waits until the page has hydrated and finished loading saved data. The D1
 * database is a fresh fake unless `options.database` gives one.
 *
 * The browser has nothing saved, so the planner starts on an empty current
 * week. Most tests need the demo week, so it is loaded next, unless `start`
 * is "new". `now` is the first `setTime`, and `timeZone` the page's time zone.
 *
 * The student has agreed to the AI Notice that goes with the settings of the
 * moment, unless `agreedToAi` is false.
 */
export async function openApp(options: {
  agreedToAi?: boolean;
  database?: { prepare(sql: string): unknown };
  now?: string;
  start?: "demo" | "new";
  timeZone?: string;
} = {}): Promise<OpenApp> {
  const { default: worker } = (await import(WORKER_URL.href)) as { default: Worker };
  const requests: SeenRequest[] = [];
  const errors: string[] = [];
  const pending: Promise<unknown>[] = [];
  const env = {
    ASSETS: {
      async fetch(input: Request | string) {
        const file = await staticFile(new URL(input instanceof Request ? input.url : input).pathname);
        return file
          ? new Response(file.body, { headers: { "content-type": file.type } })
          : new Response("Not found", { status: 404 });
      },
    },
    DB: options.database ?? createFakeD1(),
  };
  const context = {
    waitUntil(promise: Promise<unknown>) {
      pending.push(promise.catch(() => undefined));
    },
    passThroughOnException() {},
  };

  let inFlight = 0;
  let lastActivity = performance.now();
  const idle = async (quietMs = 500) => {
    const called = performance.now();
    const deadline = called + 10_000;
    while (inFlight > 0 || performance.now() - Math.max(lastActivity, called) < quietMs) {
      if (performance.now() > deadline) throw new Error(`the app stayed busy with ${inFlight} request(s)`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  };

  let origin = "";
  const server = createServer((message, out) => {
    inFlight += 1;
    lastActivity = performance.now();
    // As on Cloudflare, the request's signal aborts when the browser cancels it.
    const cancelled = new AbortController();
    out.on("close", () => {
      inFlight -= 1;
      lastActivity = performance.now();
      if (!out.writableEnded) cancelled.abort();
    });
    void (async () => {
      const url = new URL(message.url ?? "/", origin);
      const method = message.method ?? "GET";
      if (method === "GET" || method === "HEAD") {
        const file = await staticFile(url.pathname);
        if (file) {
          out.writeHead(200, { "content-type": file.type, "content-length": String(file.body.length) });
          out.end(method === "HEAD" ? undefined : file.body);
          return;
        }
      }
      const body = await bodyOf(message).catch(() => null);
      // A page that loads again gives up the requests that it still waits for.
      if (!body) return;
      requests.push({ method, path: `${url.pathname}${url.search}`, body: body.toString("utf8") });
      const response = await worker.fetch(
        new Request(url, {
          method,
          headers: headersOf(message),
          body: method === "GET" || method === "HEAD" ? undefined : body,
          signal: cancelled.signal,
        }),
        env,
        context,
      );
      await send(response, out);
    })().catch((error: unknown) => {
      errors.push(`server: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      if (!out.headersSent) out.writeHead(500);
      out.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The worker runs in this process, so its clock is this process's Date.
  let timeIsSet = false;
  const setServerTime = (now: string) => {
    if (timeIsSet) mock.timers.setTime(Date.parse(now));
    else mock.timers.enable({ apis: ["Date"], now: Date.parse(now) });
    timeIsSet = true;
  };

  let browser: Browser | null = null;
  const close = async () => {
    if (timeIsSet) mock.timers.reset();
    await browser?.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.all(pending);
  };
  try {
    browser = await chromium.launch();
    const browserContext = await browser.newContext({
      locale: "en-US",
      timezoneId: options.timeZone ?? "America/Chicago",
      viewport: { width: 1280, height: 900 },
    });
    // The page may load nothing from outside this server.
    await browserContext.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    const notice = aiNoticeId(aiReceivers(process.env));
    if (notice && options.agreedToAi !== false) {
      await browserContext.addInitScript((agreed) => localStorage.setItem("loadlens-ai-notice", agreed), notice);
    }
    const openTab = async () => {
      const tab = await browserContext.newPage();
      // A screen answers a click in milliseconds, so a test that waits this long
      // has found a break; it fails now rather than after the 30 s default.
      tab.setDefaultTimeout(10_000);
      tab.on("pageerror", (error) => errors.push(`page: ${error.message}`));
      await tab.goto(origin);
      await waitUntilLoaded(tab);
      return tab;
    };
    const setTime = async (now: string) => {
      setServerTime(now);
      await browserContext.clock.setFixedTime(now);
    };
    if (options.now) await setTime(options.now);
    const page = await openTab();
    if (options.start !== "new") await page.getByRole("button", { name: "Load demo week" }).click();
    return { page, requests, errors, idle, setTime, openTab, close };
  } catch (error) {
    // Without this the server would keep the test process alive.
    await close();
    throw error;
  }
}

/** Waits until the planner that a page shows has loaded what is saved. */
export async function waitUntilLoaded(page: Page) {
  // Each planner shows only its own save status.
  await page.getByText("Changes saved").or(page.getByText("Draft saved")).waitFor();
}

/** The name of what has the keyboard focus: a control, or a part of the page that its heading names. */
export function focusedName(page: Page) {
  return page.evaluate(() => {
    const element = document.activeElement!;
    const heading = document.getElementById(element.getAttribute("aria-labelledby") ?? "");
    return element === document.body
      ? "nothing"
      : (element.getAttribute("aria-label") ?? (heading ?? element).textContent ?? "").trim();
  });
}

/** Makes each answer take this long to reach the page, as on a slow network. */
export async function slowDown(page: Page, latency: number) {
  const network = await page.context().newCDPSession(page);
  await network.send("Network.enable");
  await network.send("Network.emulateNetworkConditions", {
    offline: false, latency, downloadThroughput: -1, uploadThroughput: -1,
  });
}

/**
 * Waits until `find` finds something and returns it, or fails with the message
 * after ten seconds. `Date` stands still once a test sets the time, so the
 * deadline must not come from it.
 */
export async function eventually<T>(find: () => T | false | undefined, message: string): Promise<T> {
  const deadline = performance.now() + 10_000;
  for (;;) {
    const found = find();
    if (found) return found;
    if (performance.now() > deadline) throw new Error(message);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Makes the page's intervals pass a hundred times faster, from the next load on. */
export async function speedUpIntervals(app: OpenApp) {
  await app.page.addInitScript(() => {
    const interval = window.setInterval.bind(window);
    Reflect.set(window, "setInterval", (run: () => void, ms: number) => interval(run, ms / 100));
  });
}
