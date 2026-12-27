import { relative } from "node:path";
import type { Plugin } from "vite";

/** Folders whose code runs on the server and nowhere else. */
const SERVER_CODE = /^(?:app\/api|db|lib\/server|worker)\//;

/**
 * Stops the build when a file for the browser imports one of the server, and
 * with it perhaps the way to a key. A type may be imported, since nothing of it
 * is left in the code.
 */
export function serverOnly(): Plugin {
  let root = process.cwd();
  return {
    name: "server-only",
    applyToEnvironment: ({ name }) => name === "client",
    configResolved(config) {
      root = config.root;
    },
    load(id) {
      const file = relative(root, id.split("?")[0]);
      if (SERVER_CODE.test(file)) this.error(`${file} is server code, and a file for the browser imports it.`);
    },
  };
}
