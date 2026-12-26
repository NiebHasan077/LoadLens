# Implementation plan

> **A record.** This is the plan by which the first version of LoadLens was built in August
> 2026. The work since then, and what comes next, is in [the backlog](./backlog.md).

## Delivery strategy

Build a complete vertical slice before adding polish. The deterministic scheduler and its tests are the product's credibility layer; the heatmap and Claude features sit on top of it.

## Phase 1: Foundation

**Status: implemented for the demo slice.**

- Scaffold a TypeScript full-stack web application
- Add environment validation for the server-only provider key (now
  `OPENROUTER_API_KEY`, with direct Anthropic retained as a legacy fallback)
- Define the domain types from `docs/data-model.md`
- Add seeded demo fixtures
- Implement mock university and mock Canvas adapters
- Add D1-backed, versioned planner snapshots with anonymous-browser ownership

**Exit condition:** The application loads normalized demo events and imported task drafts without Claude.

## Phase 2: Deterministic engine

**Status: implemented and covered by focused rule tests.**

- Normalize timestamps and availability into 15-minute slots
- Detect fixed-event conflicts
- Implement Must/Should/Could sorting
- Implement contiguous and splittable task placement
- Protect the 20% reserve and add the Must-task reserve pass
- Produce scheduled blocks, unscheduled work, metrics, and reason codes
- Add focused unit tests for every rule in `docs/scheduling-engine.md`

**Exit condition:** Fixture-based tests demonstrate Feasible, At Risk, and Infeasible plans with zero hard-constraint violations.

## Phase 3: Golden-path UI

**Status: implemented for the single-workspace MVP.**

- Build sample-data setup
- Build Estimate Needed inbox and confirmation form
- Build add/edit forms for fixed events and flexible tasks
- Build weekly heatmap plus accessible list view
- Build feasibility summary and unscheduled-work panel
- Build proposed-versus-accepted plan states
- Add basic replan diff

**Exit condition:** The complete demo works without an LLM.

## Phase 4: Claude boundary

**Status: implemented. A real API key is required only for live Claude calls.**

- Add a server-only Anthropic client
- Define a strict task-draft JSON schema
- Parse natural-language task input into a validated editable draft
- Generate a complete schedule and explanation together from bounded context
- Validate every returned placement against deterministic constraints
- Add timeouts, error handling, and manual-entry fallback
- Verify that the API key never enters the client bundle or logs

Implemented boundary details:

- Direct server-only Messages API calls with a configurable model
- Strict JSON Schema output for task drafts, explanations, and generated plans
- A parser contract that nulls fields not marked as explicitly stated
- Server validation of dates, durations, enums, field shape, and horizon bounds
- A schedule payload containing confirmed tasks, derived free windows, daily
  limits, immutable required blocks, and legal start choices
- Rejection of overlaps, unavailable time, invalid splits, incomplete coverage,
  and excessive reserve use
- No-key, timeout, service-error, and invalid-output fallbacks

**Exit condition:** Claude improves input and returns a validated schedule plus
explanation while the application remains fully usable when Claude is unavailable.

## Phase 5: Polish and evidence

- Refine the demo dataset and narrative
- Test keyboard and non-color heatmap use
- Add responsive layout and empty/error states
- Record deterministic test results
- Run user tests with several student scenarios
- Prepare the two-minute demo path and submission write-up evidence

**Exit condition:** A new user can complete the golden path in under three minutes and understand why each feasibility state was assigned.

## Phase 6: LoadLens Coach and contextual student UI

**Status: implemented and verified through Phase 8. The safety foundation,
server-only Claude route, shared drawer, both planner integrations, contextual
treatment, 30-case prompt-evaluation pass, documentation alignment, and demo
handoff are complete.**

- Add a bounded, reactive LoadLens Coach to both planners
- Keep separate nonpersistent sessions with at most twenty messages each
- Use Sonnet independently from the full-plan generator
- Support the five-response contract and one-item, explicitly confirmed changes
- Validate edit permissions, state fingerprints, and impact deterministically
- Add low-risk contextual campus-notebook message cards without calendar decoration
- Complete the phased test and prompt-evaluation gates

See [LoadLens Coach implementation and testing plan](./loadlens-coach-implementation-plan.md)
for the approved contracts, architecture, detailed phases, and acceptance criteria.

## Initial backlog order

1. Project scaffold and types
2. Demo fixtures and adapters
3. Scheduling engine tests
4. Scheduling engine implementation
5. Task confirmation flow
6. Heatmap and feasibility summary
7. Proposed/accepted plan workflow
8. ~~Claude task parser~~
9. ~~Claude schedule proposal and explanation~~
10. ~~LoadLens Coach pure contracts and deterministic action preview~~
11. ~~LoadLens Coach server route and drawer shell~~
12. ~~Weekly and Course Planner Coach integrations~~
13. ~~Deterministic contextual Coach prompt cards~~
14. ~~Coach prompt evaluation and regression evidence~~
15. ~~Coach documentation and demo preparation~~

Formal observation with external student participants remains a separate
product-validation activity; it is not represented as completed by the
engineering acceptance suite.

## Deferred backlog

- Canvas iCalendar adapter
- Calendar busy-time import and `.ics` export
- Canvas OAuth adapter
- University schedule adapter
- Additional planning strategies
- Detailed travel routing
- Completion-history personalization
- Notifications and account-backed cross-device persistence

## Known blockers and prerequisites

- A real OpenRouter API key is required only to exercise live Claude calls,
  including full-plan generation and the implemented Coach route. Coach model
  and effort settings remain independent from full-plan generation.
- The application stack is TypeScript, React, vinext, and Cloudflare Worker-compatible ESM.
- Mock fixtures must tell a clear story and be explicitly labeled as sample data.
- Duration confirmation must exist before imported assignments can enter scheduling.
- Timezone behavior must be defined and tested before UI polish.
