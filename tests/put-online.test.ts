import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test, { type TestContext } from "node:test";
import { SECURITY_HEADERS } from "../lib/server/security-headers.ts";
import { type Answer, putOnline } from "../scripts/put-online.ts";

const SECOND = 1_000;
const DAY = 24 * 60 * 60 * SECOND;

/** How long after a deployment each of Cloudflare's places gives out the new version. */
const PLACES = [0, 20 * SECOND, 45 * SECOND];

type Files = Record<string, string>;
/** The status with which the worker of a version answers, so many seconds after its deployment. */
type Worker = (path: string, seconds: number) => number;

/** A build whose page asks for a script at once, and for one that reads a PDF later. */
function build(name: string): Files {
  return {
    "404.html": `<link href="/assets/404-${name}.css">`,
    _headers: "/*",
    [`assets/404-${name}.css`]: `style ${name}`,
    [`assets/index-${name}.js`]: `script ${name}`,
    [`assets/pdf-${name}.js`]: `pdf ${name}`,
    "favicon.svg": "icon",
    "index.html": `<link href="/favicon.svg"><script src="/assets/index-${name}.js"></script><a href="/">Page ${name}</a>`,
  };
}

/**
 * A stand-in for Cloudflare. A version holds the files that lie in the build's folder
 * when Wrangler deploys it. Each request goes to another place than the one before.
 */
class Cloudflare {
  readonly calls: string[] = [];
  readonly lines: string[] = [];
  time = Date.parse("2026-12-27T16:00:00Z");
  /** What the worker of the next version answers. */
  worker: Worker = () => 200;
  /** The commands that Wrangler cannot carry out, each with the reason, and how often when it can later. */
  refuses: Record<string, { reason: string; times?: number }> = {};
  /** What becomes of an answer on its way. */
  way = (_path: string, answer: Answer) => answer;
  /** Stops the release. */
  stop = new AbortController();
  /** Is called whenever something has changed. */
  watch = () => {};
  /** How many requests there were. */
  asked = 0;

  private readonly versions: { files: Files; worker: Worker }[];
  private readonly deployments = [{ at: 0, version: 0 }];
  private readonly client: string;

  constructor(client: string, online: Files) {
    this.client = client;
    this.versions = [{ files: online, worker: () => 200 }];
  }

  /** What is online once it is everywhere. */
  get online() {
    return this.versions[this.deployments[this.deployments.length - 1].version].files;
  }

  answer(place: number, path: string) {
    const { at, version } = this.deployments.findLast((one) => one.at + PLACES[place] <= this.time)!;
    const { files, worker } = this.versions[version];
    const headers = new Headers("_headers" in files ? SECURITY_HEADERS : {});
    if (path.startsWith("/api/")) {
      return { body: Buffer.from("{}"), headers, status: worker(path, (this.time - at) / SECOND) };
    }
    const file = files[path === "/" ? "index.html" : path.slice(1)];
    return { body: Buffer.from(file ?? files["404.html"]), headers, status: file === undefined ? 404 : 200 };
  }

  private async wrangler(...args: string[]) {
    this.calls.push(args.join(" "));
    const refusal = this.refuses[args[0]];
    if (refusal && (refusal.times === undefined || refusal.times-- > 0)) throw new Error(refusal.reason);
    if (args[0] === "deployments") {
      const { version } = this.deployments[this.deployments.length - 1];
      return JSON.stringify({ versions: [{ percentage: 100, version_id: `version-${version}` }] });
    }
    if (args[0] === "deploy") {
      const files: Files = {};
      for (const entry of await readdir(this.client, { recursive: true, withFileTypes: true })) {
        const path = join(entry.parentPath, entry.name);
        if (entry.isFile()) files[relative(this.client, path)] = await readFile(path, "utf8");
      }
      this.deployments.push({ at: this.time, version: this.versions.push({ files, worker: this.worker }) - 1 });
    }
    if (args[0] === "rollback") {
      this.deployments.push({ at: this.time, version: Number(args[1].replace("version-", "")) });
    }
    this.watch();
    return "";
  }

  /** Builds a version, and puts it online. */
  async release(files: Files) {
    this.calls.length = 0;
    this.lines.length = 0;
    this.stop = new AbortController();
    await rm(this.client, { force: true, recursive: true });
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(this.client, name)), { recursive: true });
      await writeFile(join(this.client, name), text);
    }
    await putOnline({
      ask: async (path) => this.way(path, this.answer(this.asked++ % PLACES.length, path)),
      client: this.client,
      clock: {
        now: () => this.time,
        wait: async (ms) => {
          this.time += ms;
          this.watch();
        },
      },
      say: (line) => this.lines.push(line),
      stop: this.stop.signal,
      wrangler: (...args) => this.wrangler(...args),
    });
  }

  get deploys() {
    return this.calls.filter((call) => call === "deploy").length;
  }
}

async function siteBefore(t: TestContext) {
  const client = await mkdtemp(join(tmpdir(), "loadlens-client-"));
  t.after(() => rm(client, { force: true, recursive: true }));
  return new Cloudflare(client, build("first"));
}

/** A site whose version was put online by this command too. */
async function site(t: TestContext) {
  const cloudflare = await siteBefore(t);
  await cloudflare.release(build("a"));
  return cloudflare;
}

/** Fails as soon as a page comes from any place without its files. Gives every page that came. */
function watchPages(cloudflare: Cloudflare) {
  const pages = new Set<string>();
  cloudflare.watch = () => {
    for (const place of PLACES.keys()) {
      const page = cloudflare.answer(place, "/").body.toString();
      pages.add(page);
      for (const [, path] of page.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
        for (const other of PLACES.keys()) {
          assert.equal(cloudflare.answer(other, path).status, 200, `${path}, of the page from place ${place}, at place ${other}`);
        }
      }
    }
  };
  return pages;
}

test("release: whichever places answer, a page has its files at every moment", async (t) => {
  const cloudflare = await site(t);
  const pages = watchPages(cloudflare);
  await cloudflare.release(build("b"));

  assert.deepEqual([...pages], [build("a")["index.html"], build("b")["index.html"]]);
});

test("release: when the page that is online does not come as it should, nothing changes", async (t) => {
  const lost = { body: Buffer.alloc(0), headers: new Headers(), status: 0 };
  const broken = { body: Buffer.from("Internal Server Error"), headers: new Headers(), status: 500 };
  for (const [path, answer, reason] of [
    ["/", lost, "/ did not answer."],
    ["/", broken, "/ answered 500."],
    ["/there-is-nothing-here", broken, "/there-is-nothing-here answered 500."],
  ] as const) {
    const cloudflare = await site(t);
    cloudflare.way = (asked, usual) => asked === path && cloudflare.deploys === 0 ? answer : usual;
    await assert.rejects(cloudflare.release(build("b")), { message: reason });
    assert.deepEqual(cloudflare.calls, ["deployments status --json"]);
  }
});

test("release: the database gets its migrations before the site changes", async (t) => {
  const cloudflare = await site(t);
  await cloudflare.release(build("b"));

  assert.deepEqual(cloudflare.calls, [
    "deployments status --json",
    "d1 migrations apply DB --remote --force",
    "deploy",
    "deploy",
  ]);
});

test("release: a page that has been open for almost a month finds the file that reads a PDF", async (t) => {
  const cloudflare = await site(t);
  await cloudflare.release(build("b"));
  const replaced = cloudflare.time;

  cloudflare.time = replaced + 29 * DAY;
  await cloudflare.release(build("c"));
  assert.equal(cloudflare.online["assets/pdf-a.js"], "pdf a");
  assert.equal(cloudflare.online["assets/pdf-b.js"], "pdf b");

  cloudflare.time = replaced + 31 * DAY;
  await cloudflare.release(build("d"));
  assert.equal(cloudflare.online["assets/pdf-a.js"], undefined);
  assert.equal(cloudflare.online["assets/pdf-b.js"], "pdf b");
  assert.equal(cloudflare.online["assets/pdf-d.js"], "pdf d");
});

test("release: the list names each file that a page may ask for, and since when the version is without it", async (t) => {
  const cloudflare = await site(t);
  const begun = new Date(cloudflare.time).toISOString();
  await cloudflare.release(build("b"));

  const { files } = JSON.parse(cloudflare.online["files.json"]);
  assert.deepEqual(files, {
    "assets/404-a.css": begun,
    "assets/404-b.css": null,
    "assets/index-a.js": begun,
    "assets/index-b.js": null,
    "assets/pdf-a.js": begun,
    "assets/pdf-b.js": null,
    "favicon.svg": null,
  });
});

test("release: a site from before there was a list gets the version in one step", async (t) => {
  const cloudflare = await siteBefore(t);
  await cloudflare.release(build("a"));

  assert.equal(cloudflare.deploys, 1);
  assert.equal(cloudflare.online["index.html"], build("a")["index.html"]);
});

test("release: a version with the same page needs one step", async (t) => {
  const cloudflare = await site(t);
  await cloudflare.release(build("a"));

  assert.equal(cloudflare.deploys, 1);
});

test("release: a version whose worker fails is taken back soon, before anybody gets its page", async (t) => {
  const cloudflare = await site(t);
  cloudflare.worker = (path) => path.startsWith("/api/planner-state") ? 500 : 200;
  const begun = cloudflare.time;
  await assert.rejects(cloudflare.release(build("b")), /planner-state\?scope=weekly answered 500/);

  assert.equal(cloudflare.deploys, 1);
  assert.match(cloudflare.calls[cloudflare.calls.length - 1], /^rollback version-1 --yes --message /);
  assert.equal(cloudflare.online["index.html"], build("a")["index.html"]);
  assert.ok(cloudflare.time - begun < PLACES[2] + 60 * SECOND, `after ${(cloudflare.time - begun) / SECOND} s`);
});

test("release: a page that would come without its files or without its security headers reaches nobody", async (t) => {
  for (const missing of ["assets/index-b.js", "assets/404-b.css", "_headers"]) {
    const cloudflare = await site(t);
    const pages = watchPages(cloudflare);
    const files = build("b");
    delete files[missing];
    await assert.rejects(cloudflare.release(files), /not everywhere/, missing);
    assert.deepEqual([...pages], [build("a")["index.html"]], missing);
  }
});

test("release: the page of a version that stopped after its first step keeps its files", async (t) => {
  const cloudflare = await site(t);
  cloudflare.watch = () => {
    if (cloudflare.deploys === 1) throw new Error("the computer went off");
  };
  cloudflare.refuses = { rollback: { reason: "the computer is off" } };
  await assert.rejects(cloudflare.release(build("b")), /the computer went off/);
  assert.equal(cloudflare.online["index.html"], build("a")["index.html"]);

  cloudflare.time += 31 * DAY;
  cloudflare.refuses = {};
  const pages = watchPages(cloudflare);
  await cloudflare.release(build("c"));
  assert.deepEqual([...pages], [build("a")["index.html"], build("c")["index.html"]]);
});

test("release: whoever stops it gets the version from before back at once", async (t) => {
  const cloudflare = await site(t);
  let stoppedAt = 0;
  cloudflare.watch = () => {
    if (cloudflare.deploys === 0 || stoppedAt > 0) return;
    stoppedAt = cloudflare.time;
    cloudflare.stop.abort(new Error("Somebody stopped it."));
  };
  await assert.rejects(cloudflare.release(build("b")), /Somebody stopped it/);
  assert.match(cloudflare.calls[cloudflare.calls.length - 1], /^rollback version-1 /);
  assert.equal(cloudflare.time, stoppedAt);

  // Before there is a deployment, nothing has to come back.
  cloudflare.watch = () => cloudflare.stop.abort(new Error("Somebody stopped it."));
  await assert.rejects(cloudflare.release(build("b")), /Somebody stopped it/);
  assert.equal(cloudflare.calls[cloudflare.calls.length - 1], "d1 migrations apply DB --remote --force");

  cloudflare.way = (_path, answer) => {
    cloudflare.stop.abort(new Error("Somebody stopped it."));
    return answer;
  };
  await assert.rejects(cloudflare.release(build("b")), /Somebody stopped it/);
  assert.deepEqual(cloudflare.calls, ["deployments status --json"]);
});

test("release: a database that hesitates for a moment takes nothing back", async (t) => {
  const cloudflare = await site(t);
  cloudflare.worker = (_path, seconds) => seconds > 50 && seconds < 65 ? 500 : 200;
  await cloudflare.release(build("b"));

  assert.equal(cloudflare.online["index.html"], build("b")["index.html"]);
});

test("release: without its migrations a version does not get online", async (t) => {
  const cloudflare = await site(t);
  cloudflare.refuses = { d1: { reason: "wrangler d1 failed: no right to do so" } };
  await assert.rejects(cloudflare.release(build("b")), /no right to do so/);

  assert.equal(cloudflare.deploys, 0);
  assert.ok(!cloudflare.calls.some((call) => call.startsWith("rollback")));
});

test("release: when Wrangler stops in the middle of a deployment, the version before comes back", async (t) => {
  const cloudflare = await site(t);
  cloudflare.refuses = { deploy: { reason: "wrangler deploy failed: a schedule is wrong" } };
  await assert.rejects(cloudflare.release(build("b")), /a schedule is wrong/);
  assert.match(cloudflare.calls[cloudflare.calls.length - 1], /^rollback version-1 /);
});

test("release: when Cloudflare refuses the new version, the log soon says that the one from before is online", async (t) => {
  const cloudflare = await site(t);
  // A token that may only read is refused each change.
  const refusal = { reason: "wrangler failed: no right to do so" };
  cloudflare.refuses = { deploy: refusal, rollback: refusal };
  const begun = cloudflare.time;
  await assert.rejects(cloudflare.release(build("b")), { message: refusal.reason });

  assert.equal(cloudflare.lines[cloudflare.lines.length - 1], "The version from before is online.");
  assert.equal(cloudflare.time, begun);
});

test("release: when Cloudflare does not take the order to bring a version back, it gets it again for some minutes", async (t) => {
  const cloudflare = await site(t);
  cloudflare.worker = (path) => path === "/api/opening" ? 500 : 200;
  cloudflare.refuses = { rollback: { reason: "wrangler rollback failed: no answer", times: 3 } };
  cloudflare.watch = () => {
    // The place that is the last to have the version from before answers next.
    if (cloudflare.calls[cloudflare.calls.length - 1].startsWith("rollback")) cloudflare.asked = 2;
  };
  await assert.rejects(cloudflare.release(build("b")), { message: "/api/opening answered 500." });
  assert.equal(cloudflare.online["index.html"], build("a")["index.html"]);
  assert.equal(cloudflare.lines[cloudflare.lines.length - 1], "The version from before is online.");

  cloudflare.refuses = { rollback: { reason: "wrangler rollback failed: no answer." } };
  let failedAt = 0;
  cloudflare.watch = () => {
    if (!cloudflare.calls.some((call) => call.startsWith("rollback"))) failedAt = cloudflare.time;
  };
  await assert.rejects(
    cloudflare.release(build("b")),
    /answered 500\. The version from before did not come back\. wrangler rollback failed: no answer\. .* rollback version-1$/,
  );
  const minutes = (cloudflare.time - failedAt) / (60 * SECOND);
  assert.ok(minutes > 2 && minutes < 5, `after ${minutes} minutes`);

  // The version that it left there is no good one to go back to, and the next release says so.
  cloudflare.watch = () => {};
  cloudflare.refuses = {};
  cloudflare.time += DAY;
  await assert.rejects(cloudflare.release(build("c")), { message: "/api/opening answered 500." });
  assert.equal(
    cloudflare.lines[cloudflare.lines.length - 1],
    "The version from before is online. It does not answer as it should either: /api/opening answered 500.",
  );
});

test("release: a file whose name the next release would refuse stops this one", async (t) => {
  const cloudflare = await site(t);
  await assert.rejects(cloudflare.release({ ...build("b"), "icon@2x.png": "icon" }), /icon@2x\.png/);

  assert.deepEqual(cloudflare.calls, ["deployments status --json"]);
});

test("release: a list that names a file outside of the site is refused", async (t) => {
  const cloudflare = await site(t);
  cloudflare.online["files.json"] = JSON.stringify({ files: { "../../worker/index.ts": null }, made: "" });
  await assert.rejects(cloudflare.release(build("b")), /not a list of its files/);

  assert.deepEqual(cloudflare.calls, ["deployments status --json"]);
});
