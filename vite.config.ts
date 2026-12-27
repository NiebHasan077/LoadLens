import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { firstPage } from "./build/first-page.ts";
import { headers } from "./build/headers.ts";
import { serverOnly } from "./build/server-only.ts";
import { sites } from "./build/sites-vite-plugin.ts";

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";

export default defineConfig(async ({ mode }) => {
  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  // The one setting that the build reads. All others are the worker's.
  const { SITE_URL = "" } = loadEnv(mode, process.cwd(), "SITE_URL");

  return {
    environments: {
      client: { build: { rolldownOptions: { input: ["index.html", "404.html"] } } },
    },
    plugins: [
      react(),
      firstPage({ siteUrl: SITE_URL }),
      headers(),
      serverOnly(),
      sites(),
      cloudflare({
        viteEnvironment: { name: "server" },
        // Bindings, flags and the D1 migrations folder: see wrangler.jsonc.
        configPath: "./wrangler.jsonc",
      }),
    ],
    // tsconfig.json says what "@/" stands for.
    resolve: { tsconfigPaths: true },
    server: {
      // The address that a Google client for this computer sends a student back to (QUICKSTART.md).
      port: 3000,
      ...(isCodexSeatbeltSandbox && { watch: { useFsEvents: false, usePolling: true } }),
    },
  };
});
