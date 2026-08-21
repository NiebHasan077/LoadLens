# LoadLens quickstart

This guide gets a local copy running with either the deterministic scheduler or
the optional OpenRouter-powered features.

## 1. Prerequisites

- Git
- Node.js 22.13 or newer
- pnpm 11 (the repository records `pnpm@11.16.0`)
- Optional: an OpenRouter account and API key

Confirm the required tools:

```bash
node --version
pnpm --version
git --version
```

## 2. Clone and install

```bash
git clone https://github.com/NiebHasan077/LoadLens.git
cd LoadLens
pnpm install
```

## 3. Configure the environment

Create the ignored local environment file:

```bash
cp .env.example .env.local
```

### Run without AI

Leave `OPENROUTER_API_KEY=replace_with_your_openrouter_key` unchanged. The
Weekly Planner's local scheduler, manual calendar editing, course planning,
heatmaps, conflict checks, metrics, and persistence remain available. Coach and
AI generation will report that the provider is unavailable without changing
calendar state.

### Enable AI features

Edit `.env.local` and replace only the placeholder value:

```dotenv
OPENROUTER_API_KEY=your_real_openrouter_key
OPENROUTER_MODEL=google/gemini-3.7-flash
OPENROUTER_EFFORT=low
OPENROUTER_COACH_MODEL=google/gemini-3.7-flash
OPENROUTER_COACH_EFFORT=medium
OPENROUTER_SITE_URL=http://localhost:3000/
OPENROUTER_APP_NAME=LoadLens
```

Keep the key server-side. Do not add it to source code, use a `VITE_` or
`NEXT_PUBLIC_` prefix, paste it into an issue, or commit `.env.local`.

The generator and Coach settings stay independent even when they use the same
model. This lets deployments tune latency and cost without changing validation.

## 4. Start LoadLens

```bash
pnpm dev
```

Open the URL printed in the terminal. It is normally
<http://localhost:3000/>; Vite will select another port if that one is busy.

The local Cloudflare development runtime supplies a D1-compatible `DB` binding.
The `planner_states` table is created automatically on first read or write, so
there is no manual database migration step for normal local use.

## 5. Verify the main workflows

### Weekly Planner

1. Open **Weekly planner**.
2. Confirm the sample calendar and feasibility metrics appear.
3. Click an open half-hour cell or **Add task** and create a personal item.
4. Use **Local scheduler** first to verify planning without an API dependency.
5. If a key is configured, select **AI + validation** and request another plan.
6. Open **Ask LoadLens**, ask `What is my busiest day?`, and try one task move.
7. Confirm the move remains a preview until **Apply**, then test Undo.

### Course Planner

1. Open **Course planner**.
2. Select and deselect candidate sections.
3. Add a common task or click an open calendar cell.
4. Switch between **Schedule** and **Workload heatmap**.
5. Confirm course conflicts are explained but official meeting times cannot be
   edited through Coach.

Planner snapshots should survive a refresh in the same browser. Coach messages
are intentionally session-only and disappear after refresh or **New conversation**.

## 6. Run the checks

```bash
pnpm test
pnpm run test:rendered
pnpm run lint
pnpm run build
pnpm eval:coach -- --mode=fixture
```

With the development server and a funded OpenRouter key available:

```bash
pnpm eval:coach -- --mode=live --base-url=http://localhost:3000
```

Live evaluation sends billable model requests. Fixture evaluation does not.

## 7. Production configuration

A complete deployment needs:

- A Cloudflare Workers-compatible server runtime
- A D1 database bound as `DB`
- `OPENROUTER_API_KEY` stored in the host's encrypted server-side secrets
- The non-secret model and attribution variables from `.env.example`
- `pnpm run build` completed successfully

Do not place the key in GitHub repository files. If a deployment service builds
from GitHub, configure the key in that service's secret manager. GitHub Pages is
not sufficient because it cannot run the server routes or D1 binding.

## Troubleshooting

### The requested port is already in use

Use the alternate URL printed by Vite, or start on a chosen port:

```bash
pnpm dev -- --port 3001
```

### AI generation or Coach says unavailable

- Confirm `.env.local` exists in the repository root.
- Confirm the key is active and has OpenRouter credit.
- Restart `pnpm dev` after changing environment values.
- Confirm the configured model supports structured JSON output.
- Continue with **Local scheduler** while the provider is unavailable.

### An AI schedule is rejected

This is expected safety behavior when a candidate overlaps, misses required
work, violates a deadline, exceeds capacity, or becomes too uneven. Retry once
or use the validated local scheduler; rejected output never modifies the saved
calendar.

### Saved sample changes are inconvenient

Use **Reset weekly data** or **Reset course draft** in the interface. Each reset
affects only the selected planner for the current anonymous browser.

## Security check before pushing a fork

```bash
git check-ignore .env.local
git ls-files .env.local
git status --short
```

The first command should print `.env.local`, the second should print nothing,
and the status output should not include an environment file.
