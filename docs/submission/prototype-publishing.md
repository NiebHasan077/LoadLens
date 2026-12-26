# Preparing the working prototype URL

> **A record of the challenge entry.** This page was written in August 2026 for the
> Pathfinders Challenge, whose judging is over. It describes the LoadLens of that time,
> so some of its steps no longer exist. The [README](../../README.md) describes LoadLens
> today.

## Recommended route: publish LoadLens with Sites

LoadLens already uses the Sites-compatible Vinext/Cloudflare architecture and a
D1 binding. A public Sites deployment is therefore the shortest path to a live
judge URL while preserving the current server routes and database-backed saved
state.

Public deployment changes external state, so it should happen only after the
owner explicitly approves it. The release sequence is:

1. Run the full unit, lint, and production-build checks.
2. Create or connect the Sites project and save its project ID in the existing
   `.openai/hosting.json` file.
3. Configure `OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, `OPENROUTER_EFFORT`,
   `OPENROUTER_COACH_MODEL`, and `OPENROUTER_COACH_EFFORT` as server-side hosted
   environment values. `OPENROUTER_SITE_URL` and `OPENROUTER_APP_NAME` are
   optional attribution values. Never copy the key into browser code or Git.
4. Deploy the current project as a public version and capture the returned URL.
5. Open that URL in a private/incognito window and verify both planners, saved
   changes after refresh, one AI-generated plan, and one Coach interaction.
6. Paste the verified public URL into the submission form.

The judge link should open without a login, allow normal interaction, and not
depend on the developer's local computer. `http://localhost:3001` is therefore
not a valid submission URL.

## Source repository option

The source repository is public at
<https://github.com/NiebHasan077/LoadLens>. The live deployment remains the
working prototype URL because GitHub Pages cannot provide the server routes,
server-side secrets, or D1 binding required by LoadLens. Keep `.env.local` and
local database artifacts ignored, and keep the repository public through
finalist announcements.

## Judge-safety checklist

- Public page works in an incognito window.
- No API key or calendar-feed secret appears in page source, logs, or Git.
- Sample data is labeled as sample/mock data.
- Empty or failed AI-provider calls do not change the schedule.
- Reset actions restore a predictable demo.
- The video and prototype links do not request access.
