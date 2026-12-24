# Product definition

## Product promise

Existing calendars show when events occur. LoadLens determines whether a student's required work can fit around those events and exposes the tradeoffs when it cannot.

The MVP answers:

> Can my required work realistically fit into this week, and if so, when should I do it?

## Primary user

A university student balancing recurring classes with assignments, exams, employment, commuting, meals, meetings, and personal tasks.

## Core problem

Course systems and calendars expose meetings and deadlines, but they do not combine those facts with the time needed to complete flexible work. Students can therefore have a calendar that looks open while still lacking sufficient usable capacity before important deadlines.

## Golden-path demonstration

1. Load a sample student's recurring classes, work hours, and mock Canvas deadlines.
2. An imported assignment appears in an Estimate Needed inbox.
3. The student confirms duration, splitting, deadline, and Must/Should/Could priority.
4. LoadLens plans the week. On request, Claude places the same blocks, and LoadLens says what that moves and why.
5. Deterministic validation rejects any broken generated schedule and preserves unplaceable work visibly.
6. The student changes or removes one commitment and requests replanning.
7. LoadLens produces a feasible plan and explains what changed.

## MVP capabilities

### Inputs

- Sample course meetings and work hours in a demo week
- Mock Canvas assignments and exams
- Manual fixed events
- Manual flexible tasks
- Student-confirmed task duration and splitting rules
- Must, Should, or Could priority
- Available hours, protected meals, and a simple commute/travel buffer
- Preferred Work Rhythm: Early Bird, Flexible, or Night Owl
- Wishes for an AI plan, in the student's own words
- A consistent 6:00 AM-to-midnight calendar range in schedule and heatmap
  views, supporting early birds and night owls without changing the axes
- A 12-hour scrollable calendar viewport with pinned weekday headings
- Campus-day Routine Templates for weekday commute and lunch commitments
- An everyday dinner Routine Template
- Commutes derived immediately around campus visits, including separate visits after long gaps
- Flexible lunch placement within a protected midday window

### Planning

- One Balanced scheduling strategy
- Hard constraints are never intentionally violated
- Must tasks are placed before Should and Could tasks
- Flexible-work minutes are distributed across eligible dates before optimizing
  time-of-day preferences
- Peak daily flexible load and the spread between the heaviest and lightest
  eligible dates are explicit planning metrics
- Work Rhythm is a soft preference; it never expands availability or overrides
  a deadline
- Splittable tasks may be divided into student-approved minimum blocks
- A fixed 20% capacity reserve is protected when possible
- Unplaceable work remains visible
- Changes produce a new proposed plan; accepted plans are not silently modified
- Claude generates placements for every required work block, and the local plan stays on screen until they pass every check
- An AI plan follows the student's wishes as far as the hard constraints allow, and
  may make the busiest day up to 2 hours busier for them
- Students may request an Alternative Proposal from unchanged inputs
- Calendar blocks open an editor for event times or task scheduling constraints

### Outputs

- Current-week heatmap
- Toggleable 30-minute workload heatmap with continuous 0–255 duration × effort intensity
- Feasible, At Risk, or Infeasible state
- Scheduled and unscheduled duration by priority
- Peak daily flexible load, daily load spread, and active flexible-work days
- Reason codes and a concise plain-language explanation
- A plan review headed “How does this plan fit your week?” that summarizes
  feasibility, load distribution, preferences, and unavoidable tradeoffs
- Proposed plan requiring explicit student acceptance
- Durable weekly edits and accepted-plan state across refreshes
- Next week, which a student can plan before the current one is over
- A copy of the week or the course draft in a file, which any browser can load
- Student-facing summary labels: Weekly Breathing Room for reserved capacity and
  Workload Balance Gap for the difference between the heaviest and lightest
  planned flexible-work days

### Start-of-semester course planning

- Select or remove candidate course sections from an expanded, scrollable mock
  registration catalogue
- Combine recurring classes with fixed commute and employment commitments
- Add a personal task once in the draft week or repeat it on selected weekdays
- Start from editable common-task templates such as commute, lunch, sports,
  campus work, study time, and club meetings
- Keep common-task templates above a five-card registration viewport, with the
  remaining mock courses available by scrolling
- Click an open half-hour calendar space to start a task at that weekday and
  time; click an existing commitment or course to inspect its details
- Edit or delete personal commitments from the calendar while keeping official
  course meeting times read-only
- Assign light, moderate, or high effort so personal tasks affect workload intensity
- Detect section overlaps immediately
- Compare occupied hours across Monday through Friday
- Toggle between schedule and aligned 30-minute workload-heatmap views
- Flag lunch-window pressure and tight transitions
- Keep this feasibility analysis separate from during-semester task scheduling
- Preserve selected sections and student-added weekly tasks across refreshes

### Claude usage

- Parse natural-language input into an editable task draft
- Generate a complete schedule from immutable blocks and legal start choices
- Validate every generated schedule before it becomes a Proposed Plan
- Compare it with the local plan in LoadLens's own words, not the model's
- Require confirmation before parsed task data enters planning

### Implemented LoadLens Coach MVP

- Explain validated results and interpret one simple schedule request at a time
- Use separate, nonpersistent Weekly and Course Planner conversations
- Prepare one-item changes without applying them automatically
- Show current versus proposed values and deterministic conflict/load impact
- Require Apply, Edit, or Cancel for every modification and allow one-step Undo
- Keep official course meetings, Canvas deadlines, and university records read-only
- Return a concise limitation for complex, multi-item, or unrelated requests
- Use a Coach-specific Sonnet configuration independent of full-plan generation
- Open only after a student action and make no model call merely by rendering a
  contextual prompt card or opening the drawer
- Supply the current active-planner calendar on every request instead of treating
  conversation history as authoritative state
- Resolve pronouns only when exactly one item is safe; otherwise ask a concise
  clarification

## Explicitly out of scope

- Production Canvas, SIS, Google Calendar, or Outlook integration
- Account creation and multi-user administration
- Generating every possible course-section combination
- Front-loaded and Compact alternative plans
- Detailed building-to-building routing
- Automatic or LLM-generated duration estimates
- Personalized prediction from completion history
- Complex recurring flexible routines
- Push notifications
- Silent automatic replanning
- Account-backed cross-device synchronization
- Grade or academic-success prediction
- General-purpose student chatbot behavior
- Multi-item conversational calendar mutations
- Persistent Coach transcripts

## Success criteria

- Every Must task is either scheduled before its deadline or explicitly reported as unscheduled.
- No proposed block overlaps a hard constraint.
- Every feasibility state is supported by visible metrics and reason codes.
- Claude output cannot bypass deterministic scheduling validation.
- A student can complete the golden path in under three minutes during the demonstration.
- Every Coach edit remains unchanged until the student presses Apply.
- Every Coach proposal identifies exactly one resolved item and reports impact
  calculated from the current planner rather than from model prose.
- Protected, ambiguous, stale, malformed, and multi-item requests fail closed.

The versioned Coach evaluation currently passes all 30 acceptance cases. See
[LoadLens Coach evaluation v1](./evals/loadlens-coach-eval-v1.md).

## Post-MVP integration order

1. Student-provided Canvas iCalendar feed (built, P3 in the backlog)
2. Read-only Google or Outlook busy-time import
3. Approved-block export through `.ics`
4. Institution-approved Canvas OAuth adapter
5. University SIS or schedule adapter
