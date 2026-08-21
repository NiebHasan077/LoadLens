# ADR 0002: Bound Claude to validated server-side advice

- **Status:** Superseded by ADR 0003
- **Date:** 2026-08-12

## Context

LoadLens benefits from natural-language input and clearer explanations, but its
central claim depends on deterministic feasibility decisions. Sending planning
authority to an LLM would make results harder to reproduce, test, and trust.
Client-side API calls would also expose the Anthropic key.

## Decision

Claude is available through two server-only, POST-only capabilities:

1. Parse untrusted student text into a schema-constrained task draft.
2. Explain a validated, minimized set of deterministic plan facts.

Parser values are retained only when Claude marks their fields as explicitly
supported by the student text. Missing duration, priority, deadline, and
splitting decisions remain blank for the student. The explanation route never
receives names, descriptions, dates, or calendar events, and its prose cannot
contain numeric claims; exact quantities stay in deterministic UI.

All model output is validated again on the server. Invalid, unavailable, or
timed-out responses fall back to manual task entry or the existing engine
summary. Claude cannot invoke tools, update planning state, accept a plan, or
call the scheduling engine.

## Consequences

- The Anthropic key and model configuration remain server-side.
- Claude failures do not block the product's core workflow.
- Identical scheduling inputs still produce identical plans.
- Students must review and confirm every parsed task before replanning.
- Explanations are intentionally less specific than the engine's numeric facts.
- New Claude capabilities require a separate validated contract rather than
  direct access to application state.
