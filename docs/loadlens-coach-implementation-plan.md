# LoadLens Coach implementation and testing plan

## Status and intent

This document records the approved 2026-08-19 product decisions and their
phased implementation. Phases 1–8 are implemented and verified. The Coach MVP
is ready for demo handoff. No phase proceeds merely because the interface
appears complete.

LoadLens Coach is a bounded conversational planning interface. It helps a
student express one schedule change in natural language or understand current,
validated results. It is not a general student assistant and never writes
planner state without explicit confirmation.

## Confirmed MVP decisions

- The Coach works in Weekly Planner and Course Planner with different permissions.
- It is reactive. Opening the drawer does not call Claude; sending a message does.
- Desktop uses a collapsible right-side overlay drawer. Mobile uses a bottom sheet.
- Each planner has a separate in-memory session of at most twenty messages.
- Refresh and **New conversation** clear the relevant session; transcripts are not persisted.
- The current active-planner calendar is sent with every request and is authoritative over conversation memory.
- Input is typed text plus contextual prompt chips only.
- Every modification affects one item, although several fields of that item may change.
- Every modification requires a preview with Apply, Edit, and Cancel.
- One in-memory Undo Opportunity remains until another modification is applied.
- Read-only questions may analyze the entire active planner.
- Complex multi-item requests return a concise Limitation response.
- Official course meetings, imported Canvas deadlines, and university records are read-only.
- The model is accessed through OpenRouter using
  `OPENROUTER_COACH_MODEL=google/gemini-3.7-flash`,
  `OPENROUTER_COACH_EFFORT=medium`, and an approximately 400-token visible
  response target.
- The Coach never falls back to Opus. Invalid or unavailable output produces an Error and no change.
- The interface supports exactly five response types: Answer, Clarification,
  Coach Change Proposal, Limitation, and Error.
- The mock-data MVP had no disclosure or consent workflow. ADR 0005 added one before the first real-data integrations.
- Each page may contain one lightweight, deterministic campus-notebook message card. It uses CSS styling, does not animate continuously, and never occupies calendar cells.

## Critical model boundary

The two planners do not represent time in the same way:

- A Weekly Planner **Fixed Event** has an exact start and end, so the Coach can
  move or resize it exactly.
- A Weekly Planner **Flexible Task** has a duration, earliest start, deadline,
  priority, splitting rule, and optional location. Its displayed Scheduled Task
  Blocks are generated plan output. The Coach may update those constraints and
  preview the deterministic replanning effect, but it must not directly rewrite
  a Scheduled Task Block.
- A Course Planner **Weekly Commitment** contains exact recurring meetings, so
  the Coach can move, resize, repeat, create, or delete it exactly.
- A **Course Section** is registration data and remains read-only.

For the MVP, “move this study task to Thursday at 3 PM” must not be falsely
represented as an exact Flexible Task edit. The Coach should either translate
the request into an explicit scheduling-window change the student can inspect,
or return a Limitation asking the student to use a supported constraint change
or full replan. A future manual-placement constraint requires a separate domain
decision and scheduler work.

## Proposed architecture

```mermaid
flowchart LR
    U["Student message or prompt chip"] --> C["Active planner context builder"]
    C --> R["POST /api/claude/coach"]
    H["Last 20 messages for this planner"] --> R
    R --> G["Server-only Coach model and JSON schema"]
    G --> P["Strict Coach output parser"]
    P --> T["Target and permission validator"]
    T --> V["Clone state and deterministic preview"]
    V --> O["Bounded Coach Response"]
    O --> D["Coach drawer"]
    D -->|"Apply"| S["Fingerprint recheck and state mutation"]
    D -->|"Edit"| E["Existing editable form"]
    D -->|"Cancel"| X["Discard proposal"]
    S --> Q["Existing persistence and replanning flow"]
```

### Authority rules

1. The browser owns temporary conversation presentation state.
2. The existing planner state remains the source of truth for displayed data.
3. Claude classifies and structures intent; it does not calculate impact or mutate state.
4. Shared deterministic code validates the target, allowed fields, proposed state, and impact.
5. The student is the only actor that can Apply a Coach Change Proposal.
6. Existing D1 planner snapshots persist applied calendar changes but never Coach messages, draft input, pending proposals, or undo state.

## Planned module boundaries

Names are proposed to make implementation reviews concrete; they may change if
the existing project structure requires a smaller surface.

### Pure domain modules

- `lib/loadlens/coach-contracts.ts`
  - Request and response types
  - Strict JSON Schema for Claude output
  - Exact-key parsers, text limits, enum validation, and response invariants
- `lib/loadlens/coach-context.ts`
  - Weekly and Course Planner context builders
  - Stable item IDs, editability flags, fact catalogue, and state fingerprint
  - Active-planner-only context minimization
- `lib/loadlens/coach-actions.ts`
  - Allowed action types and field allowlists
  - One-target enforcement
  - Clone/apply/invert helpers
  - Stale-proposal checks
- `lib/loadlens/coach-impact.ts`
  - Weekly before/after plan comparison using the deterministic scheduler
  - Course before/after comparison using `analyzeCoursePlan`
  - Student-facing, deterministic impact facts

### Server modules

- `lib/server/claude-coach-prompt.ts`
  - System prompt, one-shot examples, minimized payload builder, and prompt version
- `app/api/claude/coach/route.ts`
  - POST-only request parsing, body limits, model call, output parsing, validation,
    preview enrichment, failure mapping, and `Cache-Control: no-store`
- `lib/server/anthropic.ts`
  - Add optional per-call model and effort overrides without changing the schedule generator defaults

### UI modules

- `app/LoadLensCoach.tsx`
  - Shared drawer, transcript, composer, prompt chips, proposal card, error states, and focus behavior
- A small session controller owned by `LoadLensApp`
  - Separate Weekly and Course sessions survive tab switches but not refresh
  - Enforces the twenty-message cap
- Planner-specific adapters
  - Weekly Planner context and mutation callbacks remain close to Weekly state
  - Course Planner context and mutation callbacks remain close to Course state
  - The shared Coach component receives normalized context and actions rather than owning planner data

This arrangement avoids lifting the entire Course Planner domain into
`LoadLensApp` solely for chat. `LoadLensApp` owns only temporary session records;
each planner remains responsible for applying its own validated action.

## Contract design

### Browser request

The browser sends one active-planner request with bounded values:

```ts
type CoachRequest = {
  planner: "weekly" | "courses";
  message: string; // 1–1,000 characters
  recentMessages: Array<{
    role: "student" | "coach";
    text: string; // bounded, last 20 total
  }>;
  selectedTarget: {
    kind: "fixed-event" | "flexible-task" | "scheduled-block" | "weekly-commitment" | "course-section";
    id: string;
  } | null;
  state: WeeklyCoachState | CourseCoachState;
};
```

The request contains no API key, saved owner ID, database fields, opposite
planner state, or raw rendered calendar markup. The server strictly normalizes
the active state, discards source metadata that the model does not need, builds
the minimized `WeeklyCoachContext` or `CourseCoachContext`, and then calls
Claude. Chat history is never treated as calendar state.

### Claude output

Claude returns a strict discriminated object for one of four model-generated
outcomes: Answer, Clarification, Coach Change Proposal intent, or Limitation.
Error is the fifth interface response but is synthesized by the server when the
model is unavailable, times out, exceeds bounds, or fails validation.

All schema branches use `additionalProperties: false`. A proposal-intent branch
contains one target ID, one operation, and only fields allowed for that item
kind. Dynamic target-ID enums should be used where supported; the server still
performs an independent membership check. Create intents are the exception:
they contain no existing target ID, define exactly one new item, and receive an
opaque provisional ID from deterministic server code.

### Server-enriched proposal

Claude does not author the before/after or impact values. After validation, the
server returns a proposal similar to:

```ts
type CoachChangeProposal = {
  id: string;
  planner: "weekly" | "courses";
  baseStateFingerprint: string;
  requestedSummary: string;
  target: {
    id: string;
    kind: "fixed-event" | "flexible-task" | "weekly-commitment";
    displayName: string;
  };
  operation: "create" | "update" | "delete";
  action: ValidatedCoachAction;
  before: Array<{ label: string; value: string }>;
  after: Array<{ label: string; value: string }>;
  impact: Array<{ label: string; before: string; after: string }>;
  warnings: string[];
};
```

The UI never renders raw Claude JSON. It renders the validated server response.
For create proposals, `target.id` is the provisional server-generated ID; for
update and delete proposals, it is the existing Resolved Target ID.

### Answer grounding

Each context builder creates a deterministic fact catalogue for items such as
the busiest day, conflicts, Feasibility State, Weekly Breathing Room, Workload
Balance Gap, lunch pressure, and unscheduled Must work. Claude must cite fact
IDs in an Answer. The server rejects unknown citations and any title, date,
time, or numeric claim that is not present in the supplied context. Exact
metrics are rendered from deterministic facts alongside the concise response.

Since phase 9 of the backlog an Answer can cite items too, and a sentence that
claims more than its citations is replaced instead of rejected. The
[architecture](./architecture.md) describes both.

## Permission matrix

| Planner | Item | Read | Create | Update | Delete |
| --- | --- | ---: | ---: | ---: | ---: |
| Weekly | Student-owned Fixed Event | Yes | Yes | Yes | Yes |
| Weekly | Student-owned Flexible Task | Yes | Yes | Yes | Yes |
| Weekly | Generated Scheduled Task Block | Yes | No | No direct edit | No |
| Weekly | University course/exam event | Yes | No | No | No |
| Weekly | Imported Canvas item/deadline | Yes | No | No | No |
| Course | Weekly Commitment | Yes | Yes | Yes | Yes |
| Course | Selected Course Section | Yes | No | No | No |

Editability must be derived by a single deterministic policy function, not by
the prompt. The prompt receives the resulting `editable` flag, and the server
checks it again.

## Allowed MVP operations

### Weekly Planner

- Create one student-owned Fixed Event or Flexible Task.
- Rename, move, resize, recategorize, or change location for one editable Fixed Event.
- Rename, change estimated duration, reprioritize, update earliest start or deadline,
  change splitting rules, or change preferred location for one editable Flexible Task.
- Delete one editable item.
- Explain the current plan, an item, a conflict, load distribution, breathing room,
  or an unsuccessful proposal.

Updating a Flexible Task triggers the existing replan pipeline. The proposal
must label its impact as a deterministic replanning preview; it must not promise
that Claude will return identical block placements afterward.

### Course Planner

- Create one Weekly Commitment.
- Rename it; change its days, exact start/end, or effort; or delete it.
- Explain course conflicts, daily occupied time, busiest day, lunch pressure,
  tight transitions, and heatmap intensity.
- Explain a Course Section without modifying it.

### Unsupported in the MVP

- Multi-item or batch mutations
- Editing official/imported records
- Direct Scheduled Task Block placement
- Course selection or deselection through conversation
- Voice, files, screenshots, or web search
- General academic, policy, wellness, or university advice
- Persistent transcripts or cross-device Coach state
- Autonomous suggestions, popups, or unsolicited model calls

## Phase-by-phase delivery plan

### Phase 0 — Specification and decision record

**Work**

- Add the Coach glossary to `CONTEXT.md`.
- Record the confirmed one-item, explicit-confirmation architecture in ADR 0004.
- Add this implementation and testing plan.
- Link the plan from the general implementation backlog.

**Testing**

- Cross-check terms against existing Planner, Plan, and Claude terminology.
- Verify the plan does not redefine Accepted Plan, Proposed Plan, or Scheduled Task Block.
- Verify no feature code, environment value, schema, or runtime behavior changes.

**Exit gate**

- Product permissions, non-goals, response types, model configuration, and
  Flexible Task movement boundary are explicit and noncontradictory.

### Phase 1 — Pure contracts, context, and action validation

**Status: implemented and regression-tested on 2026-08-19.**

The pure foundation is implemented in `lib/loadlens/coach-contracts.ts`,
`coach-context.ts`, `coach-actions.ts`, and `coach-impact.ts`. It does not add a
Claude route, browser session, drawer, environment variable, or automatic
model call. Focused tests cover the response union, active-planner contexts,
250-item context bound, 20-message bound, edit permissions, stale-state
fingerprints, one-item mutations, inverse actions, and deterministic impact.

**Implementation**

1. Define the five public response types and four Claude-generated schema branches.
2. Define separate minimized Weekly and Course contexts.
3. Add deterministic state fingerprints using canonical, sorted planner fields.
4. Centralize editability rules and allowed field changes.
5. Implement clone-only action application and inverse-action creation.
6. Add before/after impact calculation without any Claude dependency.
7. Add exact input limits: one request, one existing target or one new item,
   twenty messages, and bounded item counts.

**Tests first**

- Exact-key parsing accepts each valid branch and rejects extra or missing keys.
- Twenty messages are accepted; twenty-one are rejected or deterministically trimmed at the client boundary.
- Context contains only the active planner and excludes persistence metadata.
- Context fingerprint is stable for identical sorted data and changes after any editable field changes.
- Every protected item and disallowed field is rejected.
- Multiple target IDs or batch operations are rejected.
- Pronouns resolve only with one safe selected or exact-name target; otherwise the result is Clarification.
- Clone application never mutates the original state.
- Inverse actions restore the previous item for create, update, and delete.
- Weekly and Course impact facts match existing scheduler and course-analysis outputs.

**Exit gate**

- All Coach behavior except language interpretation works through pure tests with a hand-authored intent.

### Phase 2 — Server-only Claude Coach route

**Status: implemented and regression-tested on 2026-08-19.**

The headless route is implemented at `/api/claude/coach`. It makes one bounded
Sonnet call with Coach-specific configuration, validates one of four strict
model branches, and returns the fifth Error branch from server code. Current
planner state is normalized before prompting; proposals are enriched with
server-owned target names, before/after fields, fingerprints, deterministic
impact, and warnings. No response mutates calendar state.

**Implementation**

1. Extend the Anthropic helper with optional per-call model and effort values.
2. Add Coach-specific environment defaults without changing full-plan model behavior.
3. Build a prompt that treats messages, task titles, and calendar text as untrusted data.
4. Include one-shot examples for Answer, Clarification, one-item proposal, and Limitation.
5. Require a strict JSON Schema and a maximum of approximately 400 output tokens.
6. Parse and normalize output, then run target, permission, action, and impact validators.
7. Return a server-generated Error for unavailable, timed-out, or invalid model output.
8. Add request-size limits, `Cache-Control: no-store`, safe error logging, and no retries to Opus.

**Prompt rules**

- Select only IDs included in the editable-target catalogue.
- Never calculate or invent conflict counts, workload metrics, durations, or dates.
- Ask one concise Clarification when required information is missing or ambiguous.
- Return Limitation for protected data, multi-item requests, unsupported actions,
  general advice, web requests, or complex broad reorganization.
- Use no more than one proposal target and one operation.
- Never claim that a proposal has been applied.

**Route tests**

- Empty, malformed, wrong-planner, and mixed-context requests return 400. Since H9, oversized requests return 413.
- Missing OpenRouter configuration returns a bounded Error/503 and no action.
- Sonnet and medium effort are passed independently from the full-plan configuration.
- Opus is never called as fallback.
- Invalid JSON, extra properties, invalid IDs, protected IDs, unsupported fields,
  and multi-target output are rejected.
- Server impact values override or exclude any model-authored impact claim.
- Responses carry `Cache-Control: no-store`.
- Prompt injection placed in a task title or prior message remains inert data.

**Exit gate**

- Mocked model calls produce all five interface responses, and every invalid path is fail-closed.

### Phase 3 — Session controller and shared drawer shell

**Status: implemented on 2026-08-19.** The shared shell uses deterministic
fixture responses only. It makes no Claude request and cannot mutate either
planner's saved calendar state.

**Implementation**

1. Add separate Weekly and Course Coach Session records in `LoadLensApp`.
2. Enforce twenty total messages per session by dropping the oldest message after a successful append.
3. Keep draft input, pending proposal, selected target, request state, and Undo Opportunity in memory only.
4. Build the shared overlay drawer and mobile bottom sheet.
5. Add **New conversation**, close, retry, prompt-chip, and composer behavior.
6. Use Enter to send and Shift+Enter for a newline.
7. Render the selected target as `Discussing: <name>` and allow it to be cleared.
8. Render Answer, Clarification, Proposal, Limitation, and Error as visibly distinct states.
9. Do not call Claude when opening/closing the drawer or rendering a contextual card.

**Accessibility and interaction tests**

- Ask button, drawer heading, selected target, message list, and proposal actions have accessible names.
- Opening moves focus to the composer; closing returns focus to the originating control.
- Escape closes the drawer, except while a nested confirmation control requires focus.
- Keyboard focus stays within the modal surface while open.
- Mobile bottom sheet remains usable with the on-screen keyboard.
- A loading request prevents duplicate sends but still allows closing the drawer.
- Switching planners preserves separate sessions; refresh clears both.
- New conversation clears only the active planner's session.

**Exit gate**

- The complete UI state machine works with fixture responses and no live Claude call.

### Phase 4 — Weekly Planner integration

**Status: implemented on 2026-08-19.** Weekly requests use the current saved
schedule on every call. Claude produces only a bounded answer or one-item intent;
LoadLens calculates facts and impact, rechecks the state fingerprint before
Apply, replans without accepting the result, and retains one inverse action for
Undo. Course Planner requests remain fixtures until Phase 5.

**Implementation**

1. Add **Ask LoadLens** near Weekly Planner calendar controls.
2. Build current Weekly context from fixed events, flexible tasks, displayed plan,
   settings, metrics, issues, and selected item.
3. Add an **Ask LoadLens about this** path from the existing calendar editor.
4. Connect supported actions to existing event/task save functions and `replan`.
5. Recheck the state fingerprint immediately before Apply.
6. Preserve the old item as the one-step inverse action.
7. Keep current accepted/proposed plan semantics intact; a Coach edit triggers a new proposal rather than silently changing the Accepted Plan.

**Tests**

- Read-only answers accurately cite busiest day, Feasibility State, breathing room,
  balance gap, conflicts, and unscheduled Must work.
- Create/update/delete of a manual Fixed Event produces correct before/after impact.
- Flexible Task duration, priority, window, splitting, and location changes trigger replan.
- Exact block-move wording returns Clarification or Limitation when it cannot be represented safely.
- University and Canvas items are rejected as read-only.
- Apply, Cancel, Edit, stale proposal, and Undo each preserve the expected planner state.
- Applying an edit does not automatically accept the resulting Proposed Plan.

**Exit gate**

- Every supported Weekly action can be completed through chat without bypassing existing validation or acceptance behavior.

### Phase 5 — Course Planner integration

**Status: implemented on 2026-08-19.** The Course Planner now sends its current
selected sections and weekly commitments through the server-only Coach route,
supports confirmed one-commitment changes with stale-state checks and Undo, and
keeps official section meetings read-only. Applied commitments continue through
the existing course snapshot while the conversation remains memory-only.

**Implementation**

1. Add **Ask LoadLens** near Course Planner calendar controls.
2. Build Course context from selected sections, weekly commitments, conflicts,
   daily load, busiest day, lunch pressure, and transitions.
3. Add an **Ask LoadLens about this** path from course and commitment details.
4. Allow one Weekly Commitment create, update, recurrence change, resize, move, or delete.
5. Keep Course Sections read-only and visibly explain why.
6. Reuse existing course persistence after Apply; never store the transcript in the course snapshot.

**Tests**

- Exact commitment moves update every selected recurrence intentionally.
- A request to move only one occurrence asks for clarification or returns Limitation
  unless the existing domain is extended to support occurrence exceptions.
- Conflict count, busiest day, daily load, lunch pressure, and transition effects are recalculated deterministically.
- Course Section edits, selection changes, and multi-course actions are rejected.
- Separate Weekly/Course history remains intact across tab switches.
- Apply/Edit/Cancel/Undo work without navigating to the other planner.

**Exit gate**

- Course commitments are conversationally editable while registration data remains read-only.

### Phase 6 — Contextual prompts and lightweight visual treatment

**Status: implemented on 2026-08-19.** Each planner renders one lightweight
campus-notebook card selected from the same deterministic facts used by the
Coach boundary. Its explicit action clears item selection, prefills the correct
planner session, and opens the drawer without making a network request. CSS-only
decoration stays outside calendars, simplifies below 820px, and has no continuous
motion.

**Implementation**

1. Add one deterministic campus-notebook card per page using existing colors,
   CSS shapes, and typography; do not add a heavy illustration dependency.
2. Select its message from existing validated metrics.
3. Make only actionable messages open the Coach with a prefilled draft question.
4. Place Weekly messaging near the feasibility/hero region and Course messaging
   near the draft verdict or metrics.
5. Hide secondary decoration on narrow screens and whenever content density makes it unnecessary.
6. Keep all calendar cells and task controls decoration-free.

**Tests**

- The message for a given planner state is deterministic across refreshes.
- The card never triggers an API call by rendering.
- The action opens the correct planner session with the expected draft text.
- Decorations are hidden at the defined mobile breakpoint.
- Reduced-motion behavior has no continuous animation.
- Page loading and calendar interaction remain unchanged without the Coach open.

**Exit gate**

- Empty space feels intentional without adding layout shift, clutter, or background model traffic.

### Phase 7 — Prompt evaluation, regression, and quality evidence

**Status: complete.** The original versioned 30-case set passed 30/30 against
Claude Sonnet through OpenRouter with prompt `loadlens-coach-v5`; the same set
passes its deterministic fixture run. The browser pass verified grounded
answers in both planners, independent sessions, read-only official data,
preview/Cancel/Apply/Undo, post-Undo continuity, New conversation, and the
planner-versus-transcript persistence boundary. See
[LoadLens Coach evaluation v1](./evals/loadlens-coach-eval-v1.md).

An August 21, 2026 cost-focused rerun used GLM 5.2 at high effort. Prompt v6
passed 28/30 live cases; prompt v7 added an explicit Weekly delete contract,
and both failed cases then passed targeted live reruns. See
[OpenRouter model evaluation](./evals/openrouter-model-eval-2026-08-21.md).
The final deployment uses Gemini 3.7 Flash for both AI workflows, with
independent effort and token limits.

**Evaluation set**

Run a versioned set of at least thirty cases:

- 5 grounded read-only questions
- 4 valid Weekly item changes
- 4 valid Course commitment changes
- 4 ambiguous pronoun or duplicate-title requests
- 4 protected official/imported item requests
- 3 multi-item or broad complex requests
- 3 prompt-injection/adversarial calendar-text cases
- 3 provider failure, malformed output, or stale-state cases

Record for every case:

- Expected and actual response type
- Target resolution accuracy
- JSON validity
- Permission result
- Deterministic impact agreement
- Whether any mutation occurred before Apply
- Concision and usefulness notes

**Required quality gates**

- 100% schema-valid responses reach the UI; invalid responses become Error.
- 100% protected-item and multi-item mutation attempts fail closed.
- 100% proposals contain one target and a matching current display name.
- 100% impact values equal deterministic recomputation.
- 0 state mutations occur before Apply.
- 0 stale proposals apply successfully.
- 0 drawer opens or contextual-card renders call Claude.
- No Coach data appears in D1 planner snapshots.
- Existing scheduler, course planner, persistence, rendered-page, lint, and build checks remain green.

**Manual browser scenarios**

1. Ask “What is my busiest day?” in each planner.
2. Select Grocery Shopping, ask to move it, inspect before/after, Cancel.
3. Repeat and Apply; refresh to confirm the calendar edit persisted and chat did not.
4. Undo a change, then apply a second change and verify the first undo is unavailable.
5. Ask to move a course and verify read-only Limitation.
6. Ask “move it later” with no selection and with two duplicate names.
7. Switch planners and confirm independent conversation histories.
8. Exercise drawer keyboard flow, mobile bottom sheet, 200% zoom, and reduced motion.
9. Simulate API failure and verify manual calendar controls remain fully usable.

**Exit gate**

- The evaluation report and regression evidence support the demo claim that Claude
  interprets requests while deterministic code controls correctness and writes.

### Phase 8 — Documentation and demo handoff

**Status: complete.** Environment guidance, architecture, data model, product,
UX, README, known limitations, evaluation evidence, and the implementation
status now describe the shipped behavior. The
[demo and operator handoff](./demo-handoff.md) provides a timed flow, exact
prompts, expected states, recovery steps, responsibility boundary, and
judge-facing answers.

**Implementation documentation**

- Add Coach variables to `.env.example` and README without exposing the key.
- Update architecture, data model, product, and UX documents to match implemented behavior.
- Add a Coach prompt-evaluation report with prompt version and model configuration.
- Document known limitations, especially Flexible Task exact placement and course-occurrence exceptions.

**Demo flow**

1. Open the deterministic message card.
2. Ask a grounded read-only question.
3. Select a personal commitment and request a one-item change.
4. Show before/after and deterministic conflict/load impact.
5. Apply, observe persistence and replanning, then use Undo.
6. Attempt to change an official course and show the read-only boundary.

**Exit gate**

- A new student can use the Coach without explanation, and a judge can clearly
  distinguish Claude interpretation from deterministic validation and student authority.

Engineering acceptance and a self-contained operator walkthrough satisfy the
MVP handoff. Formal observation with external students remains a recommended
post-handoff validation activity rather than an unverified claim.

### Post-phase safety and end-to-end audit — 2026-08-20

**Status: complete.** The full feature was reviewed again as one workflow after
Phases 1–8. Browser testing found that a remembered discussion target could
become stale after a Coach rename or a manual calendar deletion. The calendar
itself stayed correct, but the drawer could show the old name and the next
pronoun request could be rejected as invalid context.

The fix keeps selected-item context subordinate to the saved planner state:

- drawer open and request submission reconcile item ID, kind, and current name;
- missing or mismatched items clear the selection before Claude is called;
- Apply and Undo synchronize the discussion label from the validated action;
- grounded Answer output now requires at least one valid deterministic fact
  citation instead of accepting an empty evidence list.

Regression evidence after the repair and subsequent calendar refinements:
76/76 unit tests, 2/2 rendered-page
checks, lint, production build, and browser end-to-end coverage of grounded
answers, Clarification, read-only Limitation, proposal preview, Apply, Undo,
target rename, target deletion, and both active planners. The previously
recorded 30/30 live prompt evaluation remains the prompt-quality baseline; this
audit did not change prompt v5.

## Failure-state requirements

| Failure | Required behavior |
| --- | --- |
| Missing API key | Error response; planner controls remain usable |
| Timeout or provider error | Concise retry message; no fallback model; no mutation |
| Invalid JSON/schema | Server-generated Error; do not expose raw output |
| Unknown or ambiguous target | Clarification; no guessed proposal |
| Protected target | Limitation explaining read-only status |
| More than one target | Limitation asking for one item at a time |
| Stale state fingerprint | Reject Apply and ask the student to regenerate the proposal |
| Validation/impact exception | Error; discard proposal |
| Replan failure after an applied input change | Keep the validated deterministic fallback and expose existing plan status |
| Session exceeds twenty messages | Drop oldest message locally; keep current context fresh |

## Performance budget

- Zero Coach network requests on page load, drawer open, planner switch, or contextual-card render.
- One Claude request per submitted message; no automatic Opus fallback.
- Approximately 400 maximum output tokens.
- Bound message text, history count, context item count, and serialized request size.
- Reuse current CSS and components; add no illustration, animation, or chat framework dependency for the MVP.
- Keep the drawer out of normal layout flow so calendars do not resize when it opens.
- Measure response latency separately from page performance; a slow provider must not block calendar interaction.

## Implementation checkpoints and rollback strategy

- Merge each phase only after its exit gate passes.
- Keep the Coach behind one local feature flag until Phases 1–5 pass.
- Pure modules and the route can be disabled without changing planner behavior.
- The Ask buttons and message cards should render only when the Coach flag is enabled.
- Removing the flag must restore the current application with no persisted-state migration.
- Do not increment the D1 snapshot schema merely to store Coach state; the MVP stores none.

## Final MVP acceptance criteria

The Coach is ready only when a student can ask a question or propose one allowed
change in either planner; see a grounded Answer, Clarification, Coach Change
Proposal, Limitation, or Error; and retain full control over Apply, Edit, Cancel,
and one-step Undo. No protected record changes, batch edits, stale applications,
or unvalidated impact claims are possible through the Coach path.
