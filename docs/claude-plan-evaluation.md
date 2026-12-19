# Claude-generated schedule and explanation

## Purpose

Claude generates the placement of every flexible-work block and returns the
evidence for “How does this plan fit your week?” in the same structured
response. LoadLens supplies the immutable
work-block definitions and legal starts, then deterministically validates the
complete result before it can become a **Proposed Plan**.

The prompt lives in `lib/server/claude-schedule-prompt.ts`; context construction,
the dynamic JSON schema, and validation live in
`lib/loadlens/claude-schedule.ts`; the server route is
`app/api/claude/plan-proposal/route.ts`.

## Input boundary

The server derives a minimized planning context containing:

- confirmed task identifiers, priorities, bounds, and target minutes;
- exact required block IDs and durations;
- a legal candidate-start list for every required block;
- daily preferred and absolute flexible-work limits;
- the selected Work Rhythm and its legal time-of-day candidates;
- the deterministic fallback's peak Daily Flexible Load and load-spread bounds;
- the maximum reserve use permitted by the deterministic fallback; and
- the prior proposal's blocks when the student requests an alternative.

The deterministic fallback defines safe coverage and block sizes, but its block
start times are not sent on an initial request. Claude therefore generates the
schedule rather than selecting or copying a pre-generated arrangement.

## Required output

The output format is the same for every request (`CLAUDE_SCHEDULE_SCHEMA` in
`lib/loadlens/claude-schedule.ts`), so the provider compiles it once and can
cache it. The required block IDs and each block's legal start times
(`candidateStartAts`) travel in the prompt's planning context:

```json
{
  "placements": [
    { "blockId": "essay-block-1", "startAt": "2026-09-14T14:00:00.000Z" },
    { "blockId": "essay-block-2", "startAt": "2026-09-15T19:00:00.000Z" }
  ],
  "headline": "Required work finishes before its deadlines",
  "summary": "Concise explanation of the generated schedule.",
  "whyThisPlan": ["Reason grounded in capacity and deadlines."],
  "tradeoffs": ["One block uses an allowed rather than preferred window."],
  "nextStep": "Review the proposed blocks before accepting the plan."
}
```

The schema forbids extra properties. Local validation requires every block ID
exactly once, rejects unknown and repeated IDs, and rejects any `startAt` that
is not one of that block's `candidateStartAts`, before the scheduler's own
checks run. Task IDs, durations, and end times are derived server-side.

## Prompt structure

Prompt version 25 includes:

- a clear schedule-generator role and authority boundary;
- numbered hard constraints;
- a silent placement and self-audit procedure;
- a full one-shot input/output example with coverage checks; and
- a strict JSON-only contract backed by Anthropic structured output.

The current local configuration uses `ANTHROPIC_EFFORT=medium`. The final
calibration keeps the scheduling audit and explanation evidence boundary concise
enough for medium adaptive reasoning.

If deterministic validation rejects a response, the route may make up to two
guided repair calls. Each repair includes the precise validator error and the
rejected structured response. It never relaxes a hard constraint.

## Validation boundary

The server rechecks task coverage, 15-minute alignment, non-overlap,
availability, task bounds, deadlines, split rules, daily capacity, reserve use,
peak Daily Flexible Load, and daily-load spread. Allowed but non-preferred starts
remain valid and reduce the quality score instead of being misclassified as
hard failures. Work Rhythm is also soft and cannot expand availability.

For an Alternative Proposal, the previous plan is included and an identical
result is rejected. Invalid output, timeout, missing configuration, and provider
errors all preserve the deterministic fallback. The student must explicitly
accept a Proposed Plan.

## Evaluation

The prompt history and live Sonnet results are recorded in
`docs/evals/claude-schedule-prompt-eval.md`.
