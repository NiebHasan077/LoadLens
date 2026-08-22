# LoadLens

LoadLens is a student capacity and feasibility planner. It combines classes,
deadlines, employment, commuting, meals, and personal commitments to answer a
practical question:

> Can my required work realistically fit into this week, and if so, when should I do it?

[Try the public prototype](https://loadlens-student-planner.niebhasanneom0.chatgpt.site/) ·
[Read the quickstart](QUICKSTART.md) ·
[View the repository](https://github.com/NiebHasan077/LoadLens)

![LoadLens social preview](public/og.png)

## What LoadLens does

- Builds a start-of-semester course draft and detects meeting conflicts, lunch
  pressure, tight transitions, and uneven daily load.
- Combines fixed events with flexible work in a weekly capacity plan.
- Adapts flexible work to Early Bird, Flexible, or Night Owl preferences.
- Displays the same schedule as calendar blocks or a continuous workload
  heatmap.
- Preserves planner changes across refreshes with a small Cloudflare D1 store.
- Uses **LoadLens Coach** for bounded schedule questions and one-item personal
  calendar changes in natural language.
- Requires Apply before any Coach change, recalculates impact deterministically,
  and offers one-step Undo.
- Keeps official course meetings, imported Canvas deadlines, and university
  records read-only.

## Safety boundary

OpenRouter models help interpret language and generate candidate placements;
they are not the source of truth. LoadLens code owns permissions, feasible time
windows, conflicts, deadlines, workload metrics, validation, persistence, and
state changes.

If the model is unavailable, out of credits, slow, malformed, or invalid,
LoadLens keeps the calendar unchanged and uses the deterministic local scheduler.
The Weekly Planner also lets the student select **Local scheduler** directly.

## Quick start

Requirements: Node.js 22.13 or newer and pnpm 11.

```bash
git clone https://github.com/NiebHasan077/LoadLens.git
cd LoadLens
pnpm install
cp .env.example .env.local
pnpm dev
```

Open the local URL printed by the development server, normally
<http://localhost:3000/>. LoadLens works without an API key in local-scheduler
mode. To enable AI generation and Coach, replace the placeholder
`OPENROUTER_API_KEY` in `.env.local` with your own server-side OpenRouter key.

See [QUICKSTART.md](QUICKSTART.md) for complete configuration, first-use steps,
validation commands, and troubleshooting.

## Configuration

Copy `.env.example` to `.env.local`. Never commit `.env.local`.

| Variable | Required | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | Only for AI features | Server-side OpenRouter credential. |
| `OPENROUTER_MODEL` | No | Full-plan model. Default: `google/gemini-3.7-flash`. |
| `OPENROUTER_EFFORT` | No | Full-plan reasoning effort. Default: `low`. |
| `OPENROUTER_COACH_MODEL` | No | Independent Coach model. Default: `google/gemini-3.7-flash`. |
| `OPENROUTER_COACH_EFFORT` | No | Coach reasoning effort. Default: `medium`. |
| `OPENROUTER_SITE_URL` | No | Your localhost or deployed URL for OpenRouter attribution. |
| `OPENROUTER_APP_NAME` | No | OpenRouter attribution name. Default: `LoadLens`. |

The model must support OpenRouter structured JSON output. Direct Anthropic
environment variables remain a legacy fallback when no OpenRouter key is set,
but the tested and documented configuration uses OpenRouter.

## Using the prototype

### Weekly Planner

1. Review the sample classes, deadlines, and personal commitments.
2. Add a task from the calendar or **Add task**.
3. Confirm its effort, priority, earliest start, and deadline.
4. Choose **AI + validation** or **Local scheduler**.
5. Review feasibility, workload balance, tradeoffs, and the proposed calendar.
6. Accept the plan only when it fits; later proposals remain separate until
   accepted.

### Course Planner

1. Select candidate course sections.
2. Add recurring commitments such as work, lunch, commuting, or sports.
3. Use the schedule and workload heatmap to inspect conflicts and daily load.
4. Click an open calendar cell to create a commitment at that time.

### LoadLens Coach

Open **Ask LoadLens** from either planner. The Coach can answer grounded
questions immediately and can propose one editable personal-calendar change at
a time. A modification always shows the resolved item, current and proposed
values, and validated impact before **Apply**, **Edit**, or **Cancel**.

## Development commands

```bash
pnpm test
pnpm run test:rendered
pnpm run lint
pnpm run build
pnpm eval:coach -- --mode=fixture
```

For a live Coach evaluation, start the app with an OpenRouter key and run:

```bash
pnpm eval:coach -- --mode=live --base-url=http://localhost:3000
```

The current verified baseline is 91 unit tests, 2 rendered-page tests, a clean
lint run, and a successful production build.

## Architecture

- React 19 and Vinext/Vite for the application and server routes
- TypeScript deterministic scheduling, validation, permissions, and metrics
- OpenRouter structured-output API, with Gemini 3.7 Flash as the tested default
- Cloudflare Worker runtime and D1-backed anonymous planner snapshots
- In-memory, per-planner Coach conversations that disappear on refresh

Some internal types and `/api/claude/*` route names retain their original
prototype names for backward compatibility. Runtime provider selection is
handled server-side and currently prefers OpenRouter.

## Data and privacy

The repository contains mock university and Canvas data only. Local development
uses a project-local D1-compatible store and creates its planner table on first
use. Hosted deployments must provide a D1 binding named `DB`.

An anonymous HTTP-only cookie separates browser snapshots. The MVP does not
provide accounts, cross-device sync, transcript persistence, or production
institutional integrations.

## Deployment

The public demo is hosted with ChatGPT Sites. GitHub Pages alone cannot host the
complete application because LoadLens requires server routes, server-only API
secrets, and D1 storage. Any alternative host must provide a Cloudflare
Workers-compatible runtime, a `DB` binding, and the environment variables above.

## Documentation

- [Quickstart and configuration](QUICKSTART.md)
- [Product definition](docs/product.md)
- [Domain language](CONTEXT.md)
- [System architecture](docs/architecture.md)
- [Data model](docs/data-model.md)
- [Scheduling engine](docs/scheduling-engine.md)
- [User experience](docs/ux.md)
- [OpenRouter model evaluation](docs/evals/openrouter-model-eval-2026-08-21.md)
- [LoadLens Coach evaluation](docs/evals/loadlens-coach-eval-v1.md)
- [Demo and operator handoff](docs/demo-handoff.md)
- [Pathfinders submission packet](docs/submission/README.md)
- [Architecture decisions](docs/adr/)

## MVP boundaries

- Course and Canvas records are sample data.
- Canvas iCalendar import is the first planned integration; institution-approved
  Canvas OAuth is a later adapter.
- AI output may vary and can take tens of seconds for a full week, so every
  result is validated and the local scheduler remains available.
- LoadLens is a planning aid, not an authoritative university record or a
  guarantee that a student can complete the proposed work.
