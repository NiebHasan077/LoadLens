# AI-generated schedule

## Purpose

When a student chooses **Plan with AI**, a model reads what they wish for and
places every flexible-work block of the week. LoadLens supplies the immutable
work-block definitions and legal starts, validates the complete result before it
can become a **Proposed Plan**, and then says itself what the plan changes (the
**Plan Comparison** in `docs/scheduling-engine.md`).

The prompt lives in `lib/server/claude-schedule-prompt.ts` and its worked example
in `lib/server/claude-schedule-example.ts`; context construction lives in
`lib/loadlens/planning-context.ts`, the output format and validation in
`lib/loadlens/claude-schedule.ts`, and the measures of the Wishes in
`lib/loadlens/wishes.ts`; the server route is
`app/api/claude/plan-proposal/route.ts`.

## Input boundary

The server derives a minimized planning context containing:

- confirmed task identifiers, priorities, bounds, and target minutes;
- exact required block IDs and durations;
- a legal candidate-start list for every required block;
- daily preferred and absolute flexible-work limits;
- the selected Work Rhythm and its legal time-of-day candidates;
- the Local Plan's peak Daily Flexible Load and load-spread bounds, and the minutes
  of work that have started on each day, which count in them;
- the maximum reserve use that the Local Plan needs;
- what the student wrote about the plan they would like, the names and dates of
  the days that are left to plan, and the higher peak that a plan nearer to those
  Wishes may have; and
- the prior proposal's blocks when the student requests an alternative.

All times are the student's local times with their offset from UTC, as the Wishes
are about local days and hours.

The Local Plan defines safe coverage and block sizes, but its block start times
are not sent on an initial request. The model therefore generates the schedule
rather than selecting or copying a pre-generated arrangement.

## Required output

The output format is the same for every request (`CLAUDE_SCHEDULE_SCHEMA` in
`lib/loadlens/claude-schedule.ts`), so the provider compiles it once and can
cache it. The required block IDs and each block's legal start times
(`candidateStartAts`) travel in the prompt's planning context:

```json
{
  "wishes": [
    {
      "words": "Keep Friday light",
      "kind": "light-day",
      "dates": ["2026-09-18"],
      "time": null,
      "taskId": null,
      "partOfDay": null
    }
  ],
  "placements": [
    { "blockId": "essay-block-1", "startAt": "2026-09-14T09:00:00-05:00" },
    { "blockId": "essay-block-2", "startAt": "2026-09-15T14:00:00-05:00" }
  ]
}
```

The schema forbids extra properties. Local validation requires every block ID
exactly once, rejects unknown and repeated IDs, and rejects any `startAt` that
is not one of that block's `candidateStartAts`, before the scheduler's own
checks run. Task IDs, durations, and end times are derived server-side. `wishes`
comes first, so that the model has read the Wishes when it places the work, and
is empty when the student wrote nothing. `docs/scheduling-engine.md` lists the
kinds and what makes LoadLens turn a reading down.

Until prompt version 25 the model also returned a headline, a summary, reasons,
tradeoffs and a next step, and LoadLens gave the plan a quality score. The text
took part of the waiting time, could only be checked against a list of forbidden
words, which turned down valid plans, and never compared the plan with another
one. Version 26 asks for the starts only, and version 27 for the Wishes as well.

## Prompt structure

Prompt version 27 includes:

- a clear schedule-generator role and authority boundary, which makes the
  student's words data and not instructions;
- numbered hard constraints;
- the kinds of Wishes and how LoadLens counts the work against them;
- a silent placement and self-audit procedure;
- a full one-shot input/output example with coverage checks, which a test holds
  against the real context and validator; and
- a strict JSON-only contract backed by the provider's structured output.

Its system prompt is one constant text, so the provider can cache it. The default
effort is `medium` (`ANTHROPIC_EFFORT`). Versions 26 and 27 have not run against a
live model yet, which is part of backlog item S9.

If validation rejects a response, the route may make up to two guided repair
calls. Each repair includes the precise validator error and the rejected
structured response. It never relaxes a hard constraint.

## Validation boundary

The server rechecks task coverage, 15-minute alignment, non-overlap,
availability, task bounds, deadlines, split rules, daily capacity, reserve use,
the Wishes, peak Daily Flexible Load, and daily-load spread. Allowed but
non-preferred starts remain valid, and the Plan Comparison counts them. Work
Rhythm is also soft and cannot expand availability.

For an Alternative Proposal, the previous plan is included and an identical
result is rejected. Invalid output, timeout, missing configuration, and provider
errors all leave the plan on screen as it is. The student must explicitly
accept a Proposed Plan.

## Evaluation

The prompt history and live Sonnet results up to version 25 are recorded in
`docs/evals/claude-schedule-prompt-eval.md`. The server log says how each request
of a student went (`ai_plan`, see `docs/architecture.md`).
`scripts/evaluate-claude-schedule-prompts.ts` asks a running server for AI plans
and prints their latency, attempts, moved blocks, Wishes and numbers. Its last
argument is what a student would write, such as "Keep Friday light". It calls a
live model, so it costs money and runs only with the owner's approval.
