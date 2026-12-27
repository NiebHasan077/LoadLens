# ADR 0009: Serve the page as a file, without a framework

- **Status:** Accepted
- **Date:** 2026-12-27

## Context

LoadLens began on vinext, which runs an app that is written for Next.js on a Cloudflare Worker. It has one page. The worker drew that page anew for each visit, although only two things in it depend on who asks: the account that is open, and which AI providers there are. The first page of a fresh worker took about 50 ms of computing time, and Workers Free has 10 ms for a request. vinext writes the page's data into inline scripts, so no rule could say which scripts may run. And 48 of the 106 known holes that `pnpm audit` found in December 2026 were in packages that came with Next.js and vinext.

## Decision

The build draws the page once, and Cloudflare serves it as a file.

- **The page holds the screen that everybody sees first.** `build/first-page.ts` draws it into `index.html`, and the page's script takes over from there (`app/main.tsx`). What only the server knows, the page asks for when it opens.
- **The worker answers `/api/` and nothing else.** The file `app/api/opening/route.ts` answers `/api/opening`, as before. Cloudflare serves every other address without asking the worker, and `404.html` where there is nothing.
- **Vite builds both parts, with React's plugin and Cloudflare's.** Nothing took the place of vinext. A newer vinext would still draw the page in the worker, and a framework for many pages brings a router that one page has no use for.

## Consequences

- A visit costs the worker two short answers and no page.
- The page holds no script of its own, so one short rule can name the scripts that may run.
- The worker is half as large, and the browser loads a sixth less code for the same screens.
- A page with an address of its own would need a second HTML file or a router. The two planners stay on one page.
- The build has to stop server code on its way into the browser's files, which vinext did for the files that asked for it. `build/server-only.ts` does it for whole folders.
- The public demo on ChatGPT Sites was made with vinext. This version has not been tried there.
