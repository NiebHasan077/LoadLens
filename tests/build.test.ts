import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build, type Plugin, type Rolldown } from "vite";
import { firstPage } from "../build/first-page.ts";
import { serverOnly } from "../build/server-only.ts";

// What LoadLens adds to Vite's build, tried without writing a file. What
// `pnpm build` makes of all of it is in tests/rendered-page.test.mts and
// tests/rendered-router.test.mts.

async function buildForBrowser(input: string, ...plugins: Plugin[]) {
  const result = await build({
    build: { rolldownOptions: { input }, write: false },
    configFile: false,
    logLevel: "silent",
    plugins,
    resolve: { tsconfigPaths: true },
    root: fileURLToPath(new URL("..", import.meta.url)),
  });
  return (result as Rolldown.RolldownOutput).output;
}

/** Stands for a file of the browser's code that imports another one. */
function importing(file: string): Plugin {
  return {
    name: "importing",
    resolveId: (id) => (id === "importing" ? id : undefined),
    load: (id) => (id === "importing" ? `import "/${file}";` : undefined),
  };
}

test("build: server code in a file for the browser stops it", async () => {
  await buildForBrowser("importing", importing("lib/loadlens/labels.ts"), serverOnly());
  for (const file of ["app/api/account/route.ts", "db/runtime-env.ts", "lib/server/ai-provider.ts", "worker/api.ts"]) {
    await assert.rejects(
      buildForBrowser("importing", importing(file), serverOnly()),
      new RegExp(`${file} is server code, and a file for the browser imports it`),
    );
  }
});

test("build: other sites learn the full address of LoadLens and of its picture", async () => {
  const output = await buildForBrowser("index.html", firstPage({ siteUrl: "https://loadlens.example/" }));
  const page = output.find(({ fileName }) => fileName === "index.html");
  assert.ok(page?.type === "asset");
  const { source } = page;
  assert.match(String(source), /<meta property="og:url" content="https:\/\/loadlens\.example\/" \/>/);
  assert.match(String(source), /<meta property="og:image" content="https:\/\/loadlens\.example\/og\.png" \/>/);
});
