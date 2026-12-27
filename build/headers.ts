import type { Plugin } from "vite";
import { SECURITY_HEADERS } from "../lib/server/security-headers.ts";

function rule(path: string, headers: Record<string, string>) {
  return [path, ...Object.entries(headers).map(([name, value]) => `  ${name}: ${value}`), ""].join("\n");
}

/**
 * The text of the file `_headers`, where Cloudflare reads which headers belong to
 * the files that it serves without the worker. The worker gives its own answers
 * the same security headers.
 *
 * The names of `assets` change with their content, so a browser may keep them.
 * Each has a rule of its own: one for the whole folder would also be for a file
 * that is not there, and a browser that asked for a file of a new version too
 * early would be told to keep that answer for a year.
 */
export function headersFile(assets: readonly string[]): string {
  return [
    rule("/*", SECURITY_HEADERS),
    // With the Back button a browser shows a page as it left it. After a sign-out
    // that would be the week of the account, so it may not keep the page.
    rule("/", { "Cache-Control": "no-store" }),
    ...assets.map((name) => rule(`/${name}`, { "Cache-Control": "public, max-age=31536000, immutable" })),
  ].join("\n");
}

/** Writes `_headers` for what the build has made. */
export function headers(): Plugin {
  return {
    name: "headers",
    applyToEnvironment: ({ name }) => name === "client",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const assets = Object.keys(bundle).filter((name) => name.startsWith("assets/")).sort();
        this.emitFile({ fileName: "_headers", source: headersFile(assets), type: "asset" });
      },
    },
  };
}
