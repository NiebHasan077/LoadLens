# LoadLens

LoadLens is a student capacity and feasibility planner. It combines fixed academic commitments, imported deadlines, and student-entered tasks to answer one practical question:

> Can my required work realistically fit into this week, and if so, when should I do it?

Public prototype: <https://loadlens-student-planner.niebhasanneom0.chatgpt.site>

The MVP is deliberately narrower than a general calendar. It spreads flexible
work across the eligible week, adapts placements to an Early Bird, Flexible, or
Night Owl work rhythm, protects hard constraints and a 20% capacity reserve,
leaves impossible work visibly unscheduled, and explains how the plan fits the
student's week.

## Current status

The MVP functional slices are implemented. They include normalized demo
data, source adapters, a deterministic scheduling engine, the Estimate Needed
flow, an interactive weekly capacity map, feasibility and tradeoff reporting,
explicit proposed-versus-accepted plan states, and server-only Claude assistance
for editable task drafts and validated schedule proposals with their grounded
explanations. A small Cloudflare D1 store preserves weekly-planner edits,
accepted plans, course selections, and student-added weekly tasks across page
refreshes. The UI also includes a
toggleable 30-minute workload heatmap and a start-of-semester course planner with
student-added weekly tasks, an aligned workload heatmap, section conflicts,
daily load, lunch-window, and tight-transition analysis.

The implemented **LoadLens Coach** can answer grounded questions about either
planner and prepare one validated personal-calendar change at a time. It shows
the resolved item, current and proposed values, and deterministic workload or
conflict effects before the student chooses Apply, Edit, or Cancel. It cannot
edit official university or Canvas records.

Run it locally with:

```bash
pnpm install
pnpm dev
```

Run the verification suite with:

```bash
pnpm test
pnpm build
pnpm test:rendered
pnpm lint
pnpm eval:coach -- --mode=fixture
```

The versioned [LoadLens Coach evaluation](docs/evals/loadlens-coach-eval-v1.md)
also supports a live run against the local server with
`pnpm eval:coach -- --mode=live --base-url=http://localhost:3001`.

## Planning documents

- [Product definition](docs/product.md)
- [Domain language](CONTEXT.md)
- [System architecture](docs/architecture.md)
- [Data model](docs/data-model.md)
- [Scheduling engine](docs/scheduling-engine.md)
- [User experience](docs/ux.md)
- [Claude plan-evaluation prompt](docs/claude-plan-evaluation.md)
- [LoadLens Coach evaluation](docs/evals/loadlens-coach-eval-v1.md)
- [Demo and operator handoff](docs/demo-handoff.md)
- [Pathfinders submission packet](docs/submission/README.md)
- [Implementation plan](docs/implementation-plan.md)
- [Architecture decisions](docs/adr/)

## MVP boundaries

The MVP uses a sample university schedule and mock Canvas data. A student-provided Canvas iCalendar feed is the first planned real integration; institution-approved Canvas OAuth is a later adapter.

Server-side models reached through OpenRouter parse natural-language task input
and generate a weekly plan with its plan review. Deterministic code still owns feasibility: it fixes
the required work blocks and legal starts, validates the complete result, and
falls back when the model is unavailable or invalid. The model cannot choose
priorities, invent task duration, bypass a hard constraint, or change an
accepted plan.

## Secret handling

The OpenRouter API key belongs in `.env.local` as `OPENROUTER_API_KEY`. It must
remain server-side and must never be committed, logged, or sent to the browser.
`OPENROUTER_MODEL` and `OPENROUTER_EFFORT` configure full-plan generation. The
tested cost-conscious defaults use `google/gemini-3.7-flash` at medium effort
for complete schedules and `z-ai/glm-5.2` at high effort for the independent
Coach route. The Coach makes one bounded call and has no automatic premium-model
fallback. `OPENROUTER_SITE_URL` and `OPENROUTER_APP_NAME` provide optional app
attribution. A direct `ANTHROPIC_API_KEY` remains supported only as a legacy
fallback when no OpenRouter key is configured.

The AI provider is optional. The Weekly Planner exposes a **Planning method** control:
students can choose **AI + validation** or **Local scheduler**. The local
scheduler works without an API call, and LoadLens switches to it automatically
when Claude times out, returns invalid output, has no available credits, or is
otherwise unavailable. Manual entry, editing, feasibility checks, and replanning
therefore remain usable. With a key, Claude may:

**AI + validation** is the default on each page load. If the most recently
saved proposal used the local scheduler, LoadLens attempts a fresh validated
Claude proposal and falls back locally again if that call cannot complete.

- extract explicitly stated task details into student-editable fields;
- generate a complete schedule and its explanation in one call;
- interpret one bounded LoadLens Coach request through the server-only route.

The Coach route is implemented as a server-only safety boundary. Both planners
send their current saved state to that route, render grounded facts and
deterministically validated one-item proposals, require explicit Apply, and
offer one-step Undo. Each Apply rechecks a state fingerprint and rejects stale
proposals. Weekly edits replan without silently replacing an accepted plan;
Course edits can change only personal weekly commitments and then reuse the
existing course-draft persistence. Official university meetings and imported
Canvas items remain read-only. Conversations stay separate and memory-only.
The selected discussion target is reconciled with the authoritative calendar
when the drawer opens and before every request, so a manual rename or deletion
cannot leave Claude acting on stale item context.

Each planner also shows one deterministic planning-nudge card near its summary.
The message comes from validated schedule metrics, never from a background
model call. Its explicit **Ask LoadLens** action opens the correct temporary
  conversation with a suggested question already entered; the AI provider is called only
after the student sends it.

For a short competition walkthrough, use the exact prompts and reset procedure
in the [demo and operator handoff](docs/demo-handoff.md).

## Saved data

LoadLens stores one versioned weekly-planner snapshot and one course-planner
snapshot per anonymous browser. The browser receives only an opaque, HTTP-only
owner cookie; the schedule data remains in D1. Use the reset action in either
planner to remove that planner's saved snapshot and return to sample data.

For schedule generation, Claude receives confirmed task data, derived free
windows and daily limits, immutable required blocks, and legal start choices.
It does not receive the Anthropic key or fixed-event titles. Every schedule is
server-validated, and only the student can accept a plan.
