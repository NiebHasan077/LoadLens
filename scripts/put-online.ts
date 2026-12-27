import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { SECURITY_HEADERS } from "../lib/server/security-headers.ts";

// How a new version gets online without a moment in which a page has no files.
//
// Cloudflare takes up to a minute until every place gives out a new version, and a
// browser may ask one place for the page and another for its files. So the new
// files come first, beside the page that is online, and the page follows once they
// are everywhere: https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/
//
// A page that somebody has open asks for more files later, as for the one that
// reads a PDF. So the site keeps the files of older versions for a month, and says
// in files.json which files it has. Each version takes them over from there.

const LIST = "files.json";
const KEPT_MS = 30 * 24 * 60 * 60 * 1_000;

/** The pages of the build, each with an address where Cloudflare answers with it, and the status of that answer. */
const PAGES = [["index.html", "/", 200], ["404.html", "/there-is-nothing-here", 404]] as const;

/** What a page that opens asks the worker, which reads its settings and the database for it and changes nothing. */
const QUESTIONS = ["/api/opening", "/api/planner-state?scope=weekly"];

const PAUSE_MS = 5_000;
/** For so long every answer has to be right before the version counts as online everywhere. */
const RIGHT_FOR_MS = 60_000;
const GIVE_UP_AFTER_MS = 5 * 60_000;
/** So many times the worker may fail to answer. A database that hesitates once takes no version back. */
const TROUBLES = 5;
/** So many times, and so far apart, Cloudflare gets the order to bring the version from before back. */
const ROLLBACKS = 10;
const ROLLBACK_PAUSE_MS = 15_000;

/** The content of each page by the name of its file. */
type Pages = Record<string, Buffer>;

type FileList = {
  /** When the list was made, which tells one version from another. */
  made: string;
  /** Since when the newest version is without a file. Null for each file that it has. */
  files: Record<string, string | null>;
};

export type Answer = {
  /** 0 when there was no answer. */
  status: number;
  headers: Headers;
  body: Buffer;
};

type Surroundings = {
  /** The folder with what the build made for the browser. */
  client: string;
  /** Runs Wrangler and gives what it writes. Fails when Wrangler does. */
  wrangler: (...args: string[]) => Promise<string>;
  /** Asks the site for what is at a path. */
  ask: (path: string) => Promise<Answer>;
  clock: { now: () => number; wait: (ms: number) => Promise<void> };
  /** Tells the owner how far it is. */
  say: (line: string) => void;
  /** Says that somebody has stopped the release. What Wrangler does then, and a wait, may end at once. */
  stop: AbortSignal;
};

function reasonOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function outcome(path: string, { status }: Answer) {
  return status === 0 ? `${path} did not answer.` : `${path} answered ${status}.`;
}

/** What a page asks for when it opens. */
function filesOf(page: Buffer): string[] {
  return [...page.toString().matchAll(/(?:src|href)="(\/[^"]+)"/g)].map(([, path]) => path);
}

/** Whether a list may name a file so. The names in the list of the site become names of files here. */
function isName(name: string) {
  return name.split("/").every((part) => /^\w[\w.-]*$/.test(part));
}

/** Every file that the build made for a page to ask for. Fails when the list of the site cannot name one. */
export async function filesOfBuild(client: string): Promise<string[]> {
  const entries = await readdir(client, { recursive: true, withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && entry.name !== LIST && !/^[._]|\.html$/.test(entry.name))
    .map((entry) => relative(client, join(entry.parentPath, entry.name)));
  const wrong = names.find((name) => !isName(name));
  if (wrong) throw new Error(`The next release could not take ${wrong} over. Its name may have letters, digits, ".", "-" and "_".`);
  return names;
}

/** Whether this is a list that `putOnline` has made. */
function isFileList(value: unknown): value is FileList {
  const { files } = (value ?? {}) as Partial<FileList>;
  return typeof files === "object" && files !== null && Object.entries(files).every(([name, since]) => (
    isName(name) && (since === null || Number.isFinite(Date.parse(since)))
  ));
}

/**
 * Puts the build online: first the migrations of the database, then the new files,
 * then the page. When the new version does not answer as it should, or somebody stops
 * this, the version that was online before comes back, and this fails.
 */
export async function putOnline({ ask, client, clock, say, stop, wrangler }: Surroundings): Promise<void> {
  /** The version that every visitor gets. */
  async function versionOnline(): Promise<string> {
    const deployment: { versions: { percentage: number; version_id: string }[] } = JSON.parse(
      await wrangler("deployments", "status", "--json"),
    );
    const [version, ...others] = deployment.versions;
    if (others.length > 0) throw new Error("Two versions share the site. Give one of them to everybody first.");
    return version.version_id;
  }

  /** The list of what is online. Null for a site from before there was one. */
  async function filesOnline(): Promise<FileList["files"] | null> {
    const answer = await ask(`/${LIST}`);
    if (answer.status === 404) return null;
    if (answer.status !== 200) throw new Error(outcome(LIST, answer));
    const list: unknown = JSON.parse(answer.body.toString());
    if (!isFileList(list)) throw new Error(`${LIST} of the site is not a list of its files.`);
    return list.files;
  }

  async function pagesOnline(): Promise<Pages> {
    const pages: Pages = {};
    for (const [name, path, status] of PAGES) {
      const answer = await ask(path);
      if (answer.status !== status) throw new Error(outcome(path, answer));
      pages[name] = answer.body;
    }
    return pages;
  }

  /** Adds the files of older versions that a page may still ask for to those of the build. */
  async function takeOver(online: FileList["files"]): Promise<FileList["files"]> {
    const files: FileList["files"] = {};
    for (const name of await filesOfBuild(client)) files[name] = null;
    for (const [name, since] of Object.entries(online)) {
      const replaced = since ?? new Date(clock.now()).toISOString();
      if (Object.hasOwn(files, name) || clock.now() - Date.parse(replaced) > KEPT_MS) continue;
      const answer = await ask(`/${name}`);
      if (answer.status !== 200) throw new Error(outcome(name, answer));
      await mkdir(dirname(join(client, name)), { recursive: true });
      await writeFile(join(client, name), answer.body);
      files[name] = replaced;
    }
    return files;
  }

  /** Whether the site shows this page, and has everything that it and the new pages ask for. */
  async function isThere(shown: Pages, list: string): Promise<boolean> {
    const page = await ask("/");
    const paths = new Set([page.body, ...Object.values(pages)].flatMap(filesOf));
    const files = await Promise.all([...paths].map(ask));
    return page.body.equals(shown["index.html"])
      && page.headers.get("Content-Security-Policy") === SECURITY_HEADERS["Content-Security-Policy"]
      && files.every(({ status }) => status === 200)
      && (await ask(`/${LIST}`)).body.toString() === list;
  }

  /** What is wrong with the answers of the worker, or null. */
  async function trouble(): Promise<string | null> {
    for (const path of QUESTIONS) {
      const answer = await ask(path);
      if (answer.status !== 200) return outcome(path, answer);
    }
    return null;
  }

  /** Puts a version with these pages online, and waits until it is everywhere. */
  async function deploy(shown: Pages, files: FileList["files"]): Promise<void> {
    stop.throwIfAborted();
    const begun = clock.now();
    const list = JSON.stringify({ made: new Date(begun).toISOString(), files } satisfies FileList, null, 2);
    await writeFile(join(client, LIST), list);
    for (const [name] of PAGES) await writeFile(join(client, name), shown[name]);
    await wrangler("deploy");

    let rightSince = Infinity;
    let troubles = 0;
    while (clock.now() - rightSince < RIGHT_FOR_MS) {
      stop.throwIfAborted();
      await clock.wait(PAUSE_MS);
      const wrong = await trouble();
      if (wrong && ++troubles > TROUBLES) throw new Error(wrong);
      const right = !wrong && await isThere(shown, list);
      rightSince = right ? Math.min(rightSince, clock.now()) : Infinity;
      if (clock.now() - begun > GIVE_UP_AFTER_MS) throw new Error("After five minutes it was not everywhere.");
    }
  }

  /** Brings a version back, unless it is online anyway. Fails when Cloudflare never takes the order. */
  async function bringBack(version: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await wrangler("rollback", version, "--yes", "--message", "The release of the version after it failed or was stopped");
        return;
      } catch (error) {
        // A token that may change nothing has not put the new version online either.
        if (await versionOnline().catch(() => null) === version) return;
        if (attempt === ROLLBACKS) throw error;
        // Cloudflare may hesitate now and take the order in a moment.
        await clock.wait(ROLLBACK_PAUSE_MS);
      }
    }
  }

  /** What is still wrong with the answers of the worker once a version had a minute to get everywhere, or null. */
  async function troubleThatStays(): Promise<string | null> {
    const begun = clock.now();
    let wrong = await trouble();
    while (wrong && clock.now() - begun < RIGHT_FOR_MS) {
      await clock.wait(PAUSE_MS);
      wrong = await trouble();
    }
    return wrong;
  }

  const before = await versionOnline();
  const online = await filesOnline();
  const files = await takeOver(online ?? {});
  const pages: Pages = {};
  for (const [name] of PAGES) pages[name] = await readFile(join(client, name));
  const oldPages = online && await pagesOnline();

  stop.throwIfAborted();
  say("Applying the migrations that the database does not have yet.");
  await wrangler("d1", "migrations", "apply", "DB", "--remote", "--force");
  stop.throwIfAborted();

  try {
    if (oldPages && PAGES.some(([name]) => !oldPages[name].equals(pages[name]))) {
      say("Putting the new files online, with the page as it is.");
      // Should this version stay online, as when the computer goes off now, a later
      // release must not count the files of the page that it shows as replaced.
      const stillAskedFor = Object.fromEntries(Object.entries(online).filter(([, since]) => since === null));
      await deploy(oldPages, { ...files, ...stillAskedFor });
      say("They are everywhere. Putting the new page online.");
    } else {
      say("Putting the new version online.");
    }
    await deploy(pages, files);
  } catch (error) {
    const reason = reasonOf(error);
    say(`${reason} Bringing the version from before back.`);
    try {
      await bringBack(before);
    } catch (refusal) {
      throw new Error(`${reason} The version from before did not come back. ${reasonOf(refusal)} `
        + `To bring it back: pnpm exec wrangler rollback ${before}`);
    }
    const wrong = await troubleThatStays();
    say(`The version from before is online.${wrong ? ` It does not answer as it should either: ${wrong}` : ""}`);
    throw error;
  }
  say(`The new version is online everywhere. The site has ${Object.keys(files).length} files, `
    + `${Object.values(files).filter(Boolean).length} of them for pages of older versions.`);
}
