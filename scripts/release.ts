// Puts this version of LoadLens online, on the Cloudflare account that Wrangler is
// signed in to or has a token for (QUICKSTART.md, section 7):
//
//   SITE_URL=https://loadlens.<public name of the account>.workers.dev pnpm release
//
// Everybody can read the logs of a public repository, and Wrangler writes the names of
// the account into its own, often a mail address. So this passes on nothing of what
// Wrangler writes but the reason for a failure, and names no address of the site.

import { execFile } from "node:child_process";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";
import { loadEnv } from "vite";
import { type Answer, putOnline } from "./put-online.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const WRANGLER = join(ROOT, "node_modules/wrangler/bin/wrangler.js");

// The build takes the address of the site from the same places (vite.config.ts).
const { SITE_URL } = loadEnv("production", ROOT, "SITE_URL");

// Ctrl+C stops a release, and so does GitHub when somebody cancels the job.
const stop = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => stop.abort(new Error("The release was stopped.")));
}

/** Ends what is going on when somebody stops the release. What begins later brings the version from before back. */
function untilStopped(...others: AbortSignal[]): AbortSignal {
  return AbortSignal.any(stop.signal.aborted ? others : [...others, stop.signal]);
}

async function wait(ms: number): Promise<void> {
  try {
    await setTimeout(ms, undefined, { signal: untilStopped() });
  } catch {
    stop.signal.throwIfAborted();
  }
}

/** The words of an error of Wrangler that everybody may read. */
function wordsOf(error: string): string[] {
  const [first, ...others] = error.replace("✘ [ERROR]", "").split("\n").map((line) => line.trim());
  // Only an answer of Cloudflare comes with all its words. Another error may list the accounts.
  const isAnswer = first.startsWith("A request to the Cloudflare API");
  return [first, ...others.filter((line) => (
    isAnswer ? line !== "" && !line.startsWith("If you think this is a bug") : /\[code: \d+\]/.test(line)
  ))];
}

/** Why Wrangler failed, in the words of its error and of Cloudflare's own, without what is private. */
function reasonIn(written: string): string {
  return stripVTControlCharacters(written)
    // Below the first line of a message, Wrangler indents what belongs to it.
    .split(/\n(?=\S)/)
    .filter((message) => message.startsWith("✘ [ERROR]"))
    .flatMap(wordsOf)
    .join(" ")
    .replace(/Bearer .*/g, "…")
    .replace(/[0-9a-f]{32}/gi, "…")
    .replace(/\S+@\S+/g, "…")
    .replace(/https?:\/\/(?!developers\.cloudflare\.com\/)\S+|\S+\.workers\.dev\S*/g, "…");
}

async function wrangler(...args: string[]): Promise<string> {
  try {
    // Without a terminal Wrangler asks nothing and goes on.
    const { stdout } = await promisify(execFile)(process.execPath, [WRANGLER, ...args], {
      cwd: ROOT,
      maxBuffer: Infinity,
      signal: untilStopped(),
    });
    return stdout;
  } catch (error) {
    stop.signal.throwIfAborted();
    const { stderr = "" } = error as { stderr?: string };
    throw new Error(`wrangler ${args[0]} failed. ${reasonIn(stderr) || "It gave no reason."}`);
  }
}

async function ask(path: string): Promise<Answer> {
  try {
    const response = await fetch(new URL(path, SITE_URL), {
      redirect: "manual",
      signal: untilStopped(AbortSignal.timeout(30_000)),
    });
    return { body: Buffer.from(await response.arrayBuffer()), headers: response.headers, status: response.status };
  } catch {
    return { body: Buffer.alloc(0), headers: new Headers(), status: 0 };
  }
}

try {
  if (!SITE_URL) throw new Error("Give the address of the site as SITE_URL (QUICKSTART.md, section 7).");
  await putOnline({
    ask,
    client: join(ROOT, "dist/client"),
    clock: { now: Date.now, wait },
    say: console.log,
    stop: stop.signal,
    wrangler,
  });
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
