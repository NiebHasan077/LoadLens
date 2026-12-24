# ADR 0003: Allow validated Claude schedule proposals

- **Status:** Accepted
- **Date:** 2026-08-14
- **Amended:** 2026-08-17, and 2026-12-24 by ADR 0006: Claude returns the
  placements only, and LoadLens explains them

## Context

The MVP should use Claude to prepare the balanced proposal and its plan review
in the same response. Prompt-only placement is not reliable enough for
calendar safety: the ten-iteration evaluation produced plausible JSON that
still violated free time or splitting rules. The API key must also remain on the
server, and a student-approved plan must never be silently replaced.

## Decision

Claude may return a **Claude Candidate Plan** containing generated task
placements and a grounded explanation. The server gives Claude normalized
tasks, derived free windows, daily capacity limits, immutable required blocks,
and the legal start choices for each block. The initial deterministic fallback's
placements are not sent, so Claude generates rather than selects the schedule.

Deterministic code remains authoritative for input validation and for validating
the returned candidate. Exact coverage, deadlines, availability, overlaps,
splitting rules, daily capacity, and reserve use must all pass. An allowed but
non-preferred placement remains valid and affects quality metrics. A validated candidate becomes a **Proposed Plan**; an invalid or
unavailable response is discarded in favor of the deterministic fallback. Only
the student can accept or replace a plan.

Claude returns the explanation with the candidate, so the user-facing “How does
this plan fit your week?” review requires no second API call or user action.

## Consequences

- Claude generates the displayed placements, but cannot bypass feasibility rules.
- The same input may produce different valid Claude placements; validation,
  metrics, and fallback behavior remain reproducible.
- Confirmed task data, derived free windows, required block metadata, and legal
  start choices are sent to Anthropic. Fixed-event titles and the API key are not.
- Claude failure adds latency but does not block planning.
- The earlier explanation-only scheduling boundary is superseded.
