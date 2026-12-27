# ADR 0004: Require confirmed one-item Coach actions

- **Status:** Accepted
- **Date:** 2026-08-19
- **Amended:** 2026-12-27: of a task with an imported deadline the Coach can change what the
  student decides, such as its Task Estimate, and an imported class it can cancel for one week

## Context

LoadLens Coach should let students express schedule changes naturally, but direct conversational mutation would make ambiguous references, stale calendar state, and hallucinated fields capable of altering a plan. A general autonomous assistant would also blur the product boundary between explanation, scheduling, and official university data.

## Decision

Claude may return a schema-constrained intent for one Resolved Target, but it cannot update planner state. LoadLens deterministically checks edit permission, applies the proposed operation to a clone of the current active-planner state, recalculates conflicts and workload effects, and returns a Coach Change Proposal. The proposal identifies the resolved item, shows before and after values, reports deterministic impact, and requires Apply, Edit, or Cancel. Apply is rejected when the current state fingerprint differs from the proposal's base fingerprint. Official course meetings, imported Canvas deadlines, and university records remain conversationally read-only. Complex multi-item requests return a Limitation rather than a partial or guessed change.

Coach Sessions are separate for Weekly Planner and Course Planner, retain at most twenty messages in memory, and are never added to durable planner snapshots. The existing full-plan generator remains an independent capability.

## Consequences

- Natural language reduces form friction without becoming a hidden write path.
- One-item proposals are easier to validate, explain, undo, and demonstrate.
- Broad reorganization still uses the explicit full-plan proposal workflow.
- Exact moves are available for Fixed Events and Course Planner commitments; Flexible Task changes update their constraints and then replan rather than directly rewriting Scheduled Task Blocks.
- A future real-data integration must revisit disclosure and consent even though the mock-data MVP omits that workflow. ADR 0005 does.
