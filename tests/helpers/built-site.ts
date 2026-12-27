// The built site as Cloudflare answers for it: a file of dist/client comes
// without the worker, with the headers that _headers gives it, and the worker
// answers everything else. tests/rendered-router.test.mts asks Cloudflare's own
// router the same questions, so this stays true to it. Run `pnpm build` first.

import { readFile } from "node:fs/promises";
import { extname } from "node:path";

const CLIENT_ROOT = new URL("../../dist/client/", import.meta.url);
const WORKER_URL = new URL("../../dist/server/index.js", import.meta.url);

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
};

type BuiltWorker = {
  fetch(request: Request, env: unknown, context: unknown): Promise<Response>;
};

const NO_CONTEXT = { waitUntil() {}, passThroughOnException() {} };

/** A file of dist/client, or null when there is none at this path. */
export async function builtFile(pathname: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const file = new URL(`.${decodeURIComponent(pathname)}`, CLIENT_ROOT);
  if (!file.href.startsWith(CLIENT_ROOT.href)) return null;
  try {
    return new Uint8Array(await readFile(file));
  } catch {
    return null;
  }
}

/** A file of dist/client that is a text. */
export async function builtText(pathname: string): Promise<string> {
  const file = await builtFile(pathname);
  if (!file) throw new Error(`The build has no ${pathname}.`);
  return new TextDecoder().decode(file);
}

/** The rules of dist/client/_headers: the headers by the path that they are for. */
export async function headerRules(): Promise<Map<string, Record<string, string>>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> = {};
  for (const line of (await builtText("/_headers")).split("\n")) {
    if (line.trim() === "" || line.startsWith("#")) continue;
    if (/^\s/.test(line)) {
      const [name, ...value] = line.trim().split(":");
      current[name.toLowerCase()] = value.join(":").trim();
    } else {
      current = {};
      rules.set(line.trim(), current);
    }
  }
  return rules;
}

async function headersFor(pathname: string) {
  const headers = new Headers({ "cache-control": "public, max-age=0, must-revalidate" });
  for (const [path, rule] of await headerRules()) {
    const applies = path.endsWith("*") ? pathname.startsWith(path.slice(0, -1)) : pathname === path;
    if (applies) for (const [name, value] of Object.entries(rule)) headers.set(name, value);
  }
  return headers;
}

/** The answer that needs no worker, or null for a request to the API. */
async function fileAnswer(request: Request): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith("/api/")) return null;
  const name = pathname === "/" ? "/index.html" : pathname;
  const file = await builtFile(name);
  const headers = await headersFor(pathname);
  headers.set("content-type", CONTENT_TYPES[file ? extname(name) : ".html"] ?? "application/octet-stream");
  return new Response(file ?? await builtFile("/404.html"), { status: file ? 200 : 404, headers });
}

/**
 * Asks the built site. The worker gets the settings of this process, and beside them
 * what `env` holds: its database, and a setting that no process can have, as a number.
 */
export async function askBuiltSite(
  request: Request,
  env: Readonly<Record<string, unknown>> = {},
  context: unknown = NO_CONTEXT,
): Promise<Response> {
  const { default: worker } = (await import(WORKER_URL.href)) as { default: BuiltWorker };
  return await fileAnswer(request) ?? worker.fetch(request, { ...process.env, ...env }, context);
}
