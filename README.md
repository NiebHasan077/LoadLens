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
- Plans without AI, and on request lets an AI model place the work, then shows
  what that plan moves and why. One press brings the local plan back.
- Lets a student say what they would like of an AI plan in their own words, such as
  a light Friday, and shows which of these wishes the plan meets.
- Preserves planner changes across refreshes with a small Cloudflare D1 store.
- Saves a copy of a week or a course draft to a file, and loads it again in any
  browser.
- Keeps a student's plans for all of their browsers once they sign in with Google,
  which is optional.
- Takes the deadlines of a term from a course syllabus, with the words behind each
  one, once the student has checked and added them.
- Uses **LoadLens Coach** for bounded schedule questions and one-item personal
  calendar changes in natural language.
- Requires Apply before any Coach change, recalculates impact deterministically,
  and offers one-step Undo.
- Keeps official course meetings, imported Canvas deadlines, and university
  records read-only.

## Safety boundary

AI models help interpret language and generate candidate placements; they are
not the source of truth. LoadLens code owns permissions, feasible time
windows, conflicts, deadlines, workload metrics, validation, persistence, and
state changes.

If the model is unavailable, out of credits, slow, malformed, or invalid,
LoadLens keeps the calendar unchanged and uses the deterministic local scheduler.
The Weekly Planner always starts on the local scheduler and makes no model
call by itself. An AI plan is requested only when the student chooses
**Plan with AI**, and the screen names the engine that built the plan. Before
the first use of any AI feature, LoadLens shows what it sends and asks.

## Quick start

Requirements: Node.js 22.19 or newer and pnpm 11.

```bash
git clone https://github.com/NiebHasan077/LoadLens.git
cd LoadLens
pnpm install
cp .env.example .env.local
pnpm db:migrate:local
pnpm dev
```

Open the local URL printed by the development server, normally
<http://localhost:3000/>. LoadLens works without an API key in local-scheduler
mode. To enable AI generation and Coach, replace the placeholder
`ANTHROPIC_API_KEY` in `.env.local` with your own server-side Claude API key.

See [QUICKSTART.md](QUICKSTART.md) for complete configuration, first-use steps,
validation commands, and troubleshooting.

## Configuration

Copy `.env.example` to `.env.local`. Never commit `.env.local`.

Claude is the primary AI provider. OpenRouter is optional, as the provider or
as a fallback.

| Variable | Required | Purpose |
| --- | --- | --- |
| `AI_PROVIDER` | No | `claude` (default) or `openrouter`. Only this setting chooses the provider. |
| `AI_FALLBACK_PROVIDER` | No | A second provider that answers only when the first is rate limited, overloaded or times out. Off by default. |
| `ANTHROPIC_API_KEY` | Only for AI features | Server-side Claude API credential. |
| `ANTHROPIC_MODEL` | No | Schedule, syllabus and task-draft model. Default: `claude-opus-5-5`. |
| `ANTHROPIC_EFFORT` | No | Schedule generation effort. Default: `medium`. |
| `ANTHROPIC_COACH_MODEL` | No | Coach model. Default: `claude-opus-5-5`. |
| `ANTHROPIC_COACH_EFFORT` | No | Coach effort. Default: `low`. |
| `OPENROUTER_API_KEY` | Only when OpenRouter is used | Server-side OpenRouter credential. |
| `OPENROUTER_MODEL` | No | Schedule, syllabus and task-draft model. Default: `google/gemini-3.7-flash`. |
| `OPENROUTER_EFFORT` | No | Full-plan reasoning effort. Default: `low`. |
| `OPENROUTER_COACH_MODEL` | No | Independent Coach model. Default: `google/gemini-3.7-flash`. |
| `OPENROUTER_COACH_EFFORT` | No | Coach reasoning effort. Default: `medium`. |
| `OPENROUTER_SITE_URL` | No | Your localhost or deployed URL for OpenRouter attribution. |
| `OPENROUTER_APP_NAME` | No | OpenRouter attribution name. Default: `LoadLens`. |
| `CANVAS_LINK_KEY` | Only to connect Canvas calendars | Encrypts the private link to each calendar. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Only for accounts | LoadLens's client at Google, with which students sign in. |

A key that is present never selects a provider by itself. A setup that holds
only an OpenRouter key must set `AI_PROVIDER=openrouter`, or the AI features
stay off and the local scheduler plans alone. Turning on
`AI_FALLBACK_PROVIDER` means a student's text can reach a second provider, so
LoadLens then asks every student again. An OpenRouter model must support
structured JSON output.

After each start, the server's log names every AI setting that LoadLens cannot
use, such as a mistyped one, and says what it does instead.

## Using the prototype

### Weekly Planner

The planner opens on the current week in your browser's time zone, empty apart
from meals. Your week is saved for this browser as you change it.

1. Follow the four steps on the empty week: bring in your calendar, add the classes
   and shifts that it lacks, choose when you like to work, and say what you have to
   do. Or choose **Load demo week** to review a sample student's classes, deadlines,
   and personal commitments.
2. Add a task from the calendar or **Add task**.
3. Confirm its effort, priority, earliest start, and deadline.
4. Review the local plan, or choose **Plan with AI** for an AI-generated one. Under
   **Your wishes for the plan** you can first write what you would like of it.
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
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:rendered
pnpm eval:coach -- --mode=fixture
```

`pnpm test:rendered` tests the built worker, so run `pnpm build` first. Some of
these tests click through the screens in Chromium; install it once with
`pnpm exec playwright install chromium`. For a
live Coach evaluation, which sends billable requests, start the app with a
provider key and run:

```bash
pnpm eval:coach -- --mode=live --base-url=http://localhost:3000
```

Every command above must pass before a change is committed. CI runs the same
commands from `.github/workflows/ci.yml`.

## Architecture

- React 19 and Vite, whose build writes the page into a file
- TypeScript deterministic scheduling, validation, permissions, and metrics
- Claude API through the official SDK, with `claude-opus-5-5` as the default,
  and OpenRouter as an optional provider or fallback
- Mozilla's pdf.js, which the browser loads to read the PDF of a syllabus
- A Cloudflare Worker for the server routes, and D1-backed planner snapshots
- Optional sign-in with Google (OpenID Connect), without a library
- In-memory, per-planner Coach conversations that disappear on refresh

Some internal types and `/api/claude/*` route names retain their original
prototype names for backward compatibility. The provider is selected on the
server by `AI_PROVIDER`.

## Data and privacy

The repository contains mock university and Canvas data only. Local development
uses a project-local D1-compatible store, which `pnpm db:migrate:local` sets up
from the migrations in `drizzle/`. Hosted deployments must provide a D1 binding
named `DB` with the same migrations applied.

Nothing goes to an AI model before the student has agreed to it. The first use
of **Plan with AI**, the Coach, the task parser or **Read a syllabus** shows a
notice of what each of them sends, who receives it and how long they keep it. The
browser keeps the
answer, the server refuses an AI request without it, and a card at the end of
both planners shows the notice again and turns AI off. Without a provider key
nothing is sent and nothing is asked. [ADR 0005](docs/adr/0005-ask-before-data-reaches-a-model.md)
has the reasons.

Whoever has the link to a student's Canvas calendar can read that calendar. The
database keeps the link encrypted, with a key that only the server has, and no
page shows it again. The server reads the calendar with it when the student
opens the import, and once a day when they open their planner, and stores and
logs nothing of the calendar. **Disconnect** deletes the link, and so does a
year without use. Without `CANVAS_LINK_KEY`, LoadLens takes calendar files only.

An HTTP-only cookie with a random ID tells one browser's plans from another's. A
student who signs in with Google has their plans in an account instead, which
every browser they sign in with opens. LoadLens stores the ID of the Google
account, and no name or email address. The student can sign out of every browser
at once, and delete the account with all that is saved in it. An account that
nobody has used for a year is deleted. Without `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` there are no accounts.
[ADR 0008](docs/adr/0008-let-google-say-who-a-student-is.md) has the reasons.

LoadLens keeps no Coach transcripts and has no production institutional
integrations.

## Deployment

The public demo is hosted with ChatGPT Sites. `wrangler.jsonc` configures the
Worker for a Cloudflare account of its own. GitHub Pages alone cannot host the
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
- [Live check of the Coach](docs/evals/live-check-2026-12-28.md), and [of every AI feature](docs/evals/live-check-2026-12-26.md)
- [Demo and operator handoff](docs/demo-handoff.md)
- [Pathfinders submission packet](docs/submission/README.md), a record of August 2026
- [Architecture decisions](docs/adr/)

## MVP boundaries

- Course records are sample data, and so are the demo week's Canvas records. A
  student's own week can take the events and deadlines of their Canvas calendar,
  through its private link, or of a calendar file (`.ics`), such as an export from
  Google Calendar.
- Institution-approved Canvas OAuth is a later adapter.
- AI output may vary and can take tens of seconds for a full week, so every
  result is validated and the local scheduler remains available.
- LoadLens is a planning aid, not an authoritative university record or a
  guarantee that a student can complete the proposed work.
