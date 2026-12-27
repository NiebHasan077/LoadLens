import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { runnerImport, type Plugin } from "vite";

const EMPTY_ROOT = '<div id="root"></div>';

/**
 * Draws the opening screen into index.html while LoadLens is built. The page is
 * the same for everybody, so Cloudflare serves it as a file, and a student sees
 * it before its scripts are there. They take over from it (app/main.tsx).
 *
 * `siteUrl` is the address of the site. Other sites want it in full for the
 * picture that a link to LoadLens shows there. Without it they get a path.
 */
export function firstPage({ siteUrl }: { siteUrl: string }): Plugin {
  let root: string;
  return {
    name: "first-page",
    apply: "build",
    configResolved(config) {
      root = config.root;
    },
    transformIndexHtml: {
      // Before Vite looks for the files that the page names.
      order: "pre",
      async handler(html, { path }) {
        if (path !== "/index.html") return html;
        const { module } = await runnerImport<typeof import("../app/Page.tsx")>("/app/Page.tsx", {
          configFile: false,
          resolve: { tsconfigPaths: true },
          root,
        });
        const screen = renderToString(createElement(module.Page));
        return html
          .replaceAll("%SITE_URL%", siteUrl.replace(/\/$/, ""))
          .replace(EMPTY_ROOT, () => EMPTY_ROOT.replace("><", `>${screen}<`));
      },
    },
  };
}
