# Scheduling engine

## Objective

Make a Local Plan that needs no model. When the student asks for an AI Plan,
derive immutable work blocks and their legal starts from it, and let Claude
place those blocks within hard constraints, student priorities, splitting
rules, and a 20% capacity reserve.

This is constraint-aware scheduling, not academic-outcome prediction.

## Inputs

- Planning horizon: rolling 14 days; current week is emphasized in the UI
- Fixed events expanded into concrete intervals
- Confirmed flexible tasks
- Allowed and preferred availability windows
- Fixed 20% capacity reserve
- Default travel buffer where applicable
- Work Rhythm: Early Bird, Flexible, or Night Owl
- For an AI Plan only: the student's Wishes

## How the Local Plan is made

1. **Validate input**
   - Reject invalid time ranges, non-positive durations, deadlines before earliest start, and unconfirmed estimates.
2. **Normalize time**
   - Convert all intervals into the student's timezone and 15-minute planning slots.
3. **Detect fixed conflicts**
   - Flag overlapping fixed events as errors; do not pretend flexible scheduling can resolve them.
   - Name at most 100 overlaps. A few hundred events at the same time make tens of thousands.
4. **Build usable capacity**
   - Intersect availability windows with the horizon.
   - Subtract fixed events, protected boundaries, and travel buffers.
5. **Rank tasks**
   - Sort by Must, Should, Could; then earliest deadline; then least scheduling slack.
6. **Place work with reserve protected**
   - Use preferred windows while one before the deadline has room, and merely allowed
     windows only after that. The preferred ones run from 9 AM to 8 PM
     and take in the hours that the Work Rhythm asks for: from 8 AM for an Early Bird,
     until 10 PM for a Night Owl (`PREFERRED_HOURS` in `lib/loadlens/planner-week.ts`).
   - Then minimize projected Daily Flexible Load so movable work is not
     concentrated on one or two days.
   - Within similarly balanced choices, prefer starts matching the student's
     Work Rhythm.
   - For splittable tasks, create blocks no smaller than the confirmed minimum.
   - For non-splittable tasks, require one contiguous segment.
7. **Must-task reserve pass**
   - If a Must task cannot fit, allow it to consume reserve capacity and record `capacity-reserve-consumed`.
   - What can wait for the weeks after (see Waiting Work) leaves the reserve alone.
8. **Record unscheduled work**
   - Never shorten a task to make the plan appear feasible.
9. **Classify feasibility**
   - Derive the state from issues and metrics using the rules below.
10. **Try again without what the student likes**
    - The preferred windows and the rhythm may not cost the student work that fits, and
      the scheduler places one task after the other, so the first ones can take the room
      that a later one needs. A week that is not Feasible is therefore planned again
      without the windows, without the rhythm, and without both, until it is.
    - Such a plan counts when it leaves out less Must work or, with the same Must work,
      less Should work, or else when it needs less of the reserve.

## How an AI Plan is made

The page sends the week that is left to plan, the work that has started, and the
Local Plan that the student has. Left to plan is what begins after the longest wait
for an answer, so work that begins while the AI plans stays where it is.
`prepareClaudeSchedule` in `lib/loadlens/claude-schedule.ts` turns the Local Plan
into the request, and checks the answer. A Local Plan that breaks a rule or does not
hold all of the work (`isPlanOf` in `lib/loadlens/plan-rules.ts`) is not used, and the
scheduler makes one instead.

- It keeps the Local Plan's exact task coverage and block durations, without
  showing the model where those blocks were placed.
- It gives every required block a stable ID and lists its individually legal
  15-minute start times, out of the slots that the scheduler itself uses
  (`buildSlots`), so there is one rule for both plans.
- It gives the model the Local Plan's peak load and load spread as upper bounds,
  the higher peak that a plan may have for the student's Wishes, and the minutes
  that have started on each day, which count in all of them.

The model answers with the Wishes it read and one start for each block. The server
derives task IDs, durations, and end times from immutable block metadata, then
checks coverage, availability, overlap, split, capacity, reserve and balance. The
plan's numbers come from `measurePlan`, as those of a Local Plan do. A plan that
fails a check is turned down with one code: `shape`, `coverage`, `start`,
`overlap`, `reserve`, `wishes`, `balance`, or `unchanged` for an alternative that
moves nothing. The model hears the full reason for its next attempt, and the server log
gets only the code, since the reason can name a student's task.

## Wishes

A student can write, in up to 500 characters, what they would like of an AI Plan.
The model reads the Wishes out of the words, and `lib/loadlens/wishes.ts` decides
what each of them measures:

| Kind | Example | Work against it |
| --- | --- | --- |
| `light-day` | “Keep Friday light” | What the day holds beyond 1 hour |
| `free-day` | “Nothing on Sunday” | All work of the day |
| `not-before`, `not-after` | “No work after 8 PM” | Work before or after the time |
| `task-time` | “The essay in the morning” | Work on that task at another time of day |
| `other` | “Nothing boring” | None. LoadLens says that it cannot plan for it |

A Wish holds for the days it names, or for every day, and counts once when the
model lists it twice. The morning ends at 12 PM and the evening begins at 5 PM. Work
that has started counts neither for a Wish nor against it.

A reading is turned down when its passage is not in the student's words, when it
names a day that is not left to plan, or a task that the week does not have. Then
the plan is held against the Local Plan:

- More minutes against all Wishes together than in the Local Plan: turned down.
- Fewer minutes: the busiest day may be up to 2 hours busier than the Local
  Plan's, as the owner chose, and the load spread is free.
- As many minutes, or no Wish: the Local Plan's peak and spread are the bounds.

All other checks stay as they are, so no Wish moves a deadline, shortens work or
uses more of the reserve. The AI Plan keeps the words it was made with and what the
model read. What the student writes is saved with its week, and the next week
begins without it. ADR 0007 has the reasons.

## Plan Comparison

`comparePlans` in `lib/loadlens/plan-comparison.ts` holds an AI Plan against the
Local Plan that it took the place of. That plan is saved with the week, because in
the middle of one the scheduler would divide what is left in another way than the plan
that the student has followed (`localPlanFor` in `lib/loadlens/replan.ts`). For a week
from before LoadLens kept it, the scheduler makes one again as of the moment the AI
Plan was made for (`plan.generatedAt`). Both plans have the same blocks with the same
lengths, so the comparison pairs them and names each one that starts at another time,
together with the effects that the numbers show:

- into or out of the preferred hours,
- into or out of the hours of the Work Rhythm,
- off the busiest day, when the block leaves that day and it gets lighter,
- nearer to one of the student's Wishes, or further from it,
- or else only that it comes sooner or later.

Each Wish that has a measure is in it as well, in the student's words and as
LoadLens read it, with the result of both plans.

When the AI Plan misses a Wish, `lib/loadlens/nearest-plan.ts` looks for a plan of
the same work that comes nearer to all of them. It counts the quarter hours that go
against a Wish, each once, and tries to get below that in two ways:

1. The scheduler plans the work again, only where the Wishes want it and with one
   hour on a light day. The task with the least room goes first, and what finds no
   place has to go against a Wish.
2. Each block tries every other start that is free and takes no more of the
   reserve. This helps work that fits the wanted hours only in part.

When neither way gets below it, the page says that LoadLens finds no plan that comes
closer. That is an attempt and no proof. For 1,000 made-up student weeks it said so of
281 plans, and three searches of 60,000 steps each found a nearer plan for 8 of them.
When LoadLens does find one, the page does not say that the AI could have done better:
the AI may not divide the work in another way or make the busiest day more than 2 hours
busier.

**Use the local plan** puts the kept plan back. Once other work has started in the AI
Plan than in that one, the scheduler plans what is left again, and the page says so.

A model writes none of it. Before P10 it described its own plan, and a list of
forbidden words kept it from claiming numbers. That list also turned down valid
plans for words such as "one", and the text said nothing about the other plan.

## Balanced placement heuristic

Candidate slots receive deterministic penalties. Choose the lowest-penalty
valid placement, with stable timestamp ordering as the final tie-breaker.
Hard constraints and task deadlines are eligibility rules, not weighted goals.
A placement within the preferred windows goes before every other one. As a penalty
this once lost to a shorter block: an hour at 8 AM cost no more than two from 9 AM on.

Suggested penalties:

- Projected Daily Flexible Load on the candidate date (dominant penalty)
- Distance from the selected Work Rhythm's preferred time range
- Creation of a very short unusable gap
- Long uninterrupted occupied periods
- Use of reserve capacity

Exact weights should be constants covered by tests, not LLM-generated values.
The displayed balance metrics are the peak Daily Flexible Load and the spread
between the highest and lowest eligible dates. A Claude candidate is rejected
if either measure is worse than the Local Plan's, unless it is nearer to the
student's Wishes.

## Feasibility rules

### Infeasible

Any of the following is true:

- Fixed events overlap
- Any Must-task duration remains unscheduled before its deadline, unless it can
  wait
- A hard constraint would have to be violated

### At Risk

No Infeasible condition exists, but one or more are true:

- Reserve capacity was consumed
- Any Should-task duration remains unscheduled, unless it can wait

The planner names each of the two that is true, with its minutes.

### Feasible

- All Must and Should work fits before deadlines
- Hard constraints are respected
- The 20% reserve remains protected

Could work may remain unscheduled without changing Feasible to At Risk, but it must remain visible.

### Notes

Work outside the preferred hours or the Work Rhythm is a note and no reason for a state.
Its issue, `soft-preference-violated`, has the severity `info`, and `problemsOf` in
`lib/loadlens/scheduler.ts` gives the issues that count. The planner shows how many blocks
are outside the preferred hours beside the state, and the Coach does not count them as
issues. The owner chose this on 2026-12-25 (P32): before, more than half of the ordinary
weeks read At Risk although all of their work fit.

A deadline without an estimate is not in the plan, so the state says nothing about it.
The planner counts those of the week (`deadlinesLeftOut` in `lib/loadlens/later-work.ts`)
and names them beside the state.

### Waiting Work

Unscheduled Work can wait when its deadline is after the week and the study
hours in between can hold it (`lib/loadlens/later-work.ts`). Half of those hours
count as free, since classes, meals and the reserve take the rest, and all
Waiting Work that is due by then and at least as important shares them. So 7
hours due on the Monday night after the week can wait, and two tasks of 6 hours
cannot both. A task that starts only after the week always waits, since nothing
in this week could help it. Waiting Work is in no unscheduled number of the
plan and causes no issue, but the planner still shows it.

## Replanning

- Input changes never mutate the accepted plan.
- Generate a new proposed plan from the latest input.
- A replan in the middle of a week (`planAt` in `lib/loadlens/replan.ts`)
  leaves every block that has started where it is and counts it as done. The
  rest is planned from the next quarter hour on, or from the end of a block in
  progress: what is left of each task, around the events and study hours still
  ahead. A finished task is neither planned again nor reported as missed.
- When the student says that a started block was not done, the block leaves the plan
  (`withBlockEnding`), or ends early for an event that lies on top of it. A replan then
  finds those minutes among what is left of the task, so the plan's numbers, what is
  saved and the next week follow without a record of their own. Undo puts the block back
  up to the moment other work took its place (`withBlocksBack`). The plan from before the
  change, also an AI plan, returns as it was as long as no other work has started since.
- What is left of a task, or its part in a planned next week, may no longer divide
  into the student's shortest block. Then the blocks get shorter: 150 minutes are
  not two blocks of 90 to 120, so they become two of 75.
- The scheduler counts today's started work in today's load, so replanning
  several times a day does not pile the week onto that day.
- Claude gets only that rest, and its plan is shown together with the started
  blocks. When nothing is left to plan, no request is sent. An answer that comes
  after other work has started than it was made for is not used.
- A plan keeps the numbers of the moment it was made, and `planAsOf` measures it
  again as of now. In a week under way, feasibility, issues and breathing room
  cover what is still ahead, the load balance covers the days from today on, and
  the scheduled minutes still count the started work. The numbers are those of a
  replan that moves nothing, so a Coach preview compares two plans measured at the
  same moment. A saved plan from before a rule changed gets the state of today's rules.
- Only what is shown is measured again. The plan, its fingerprint and what is
  saved stay the same, so passing time neither saves anything nor makes a
  Coach proposal stale.
- A week that follows a saved one is planned from now on, with what is left of
  each task: started work counts as done, as in a replan. A task whose deadline
  comes before the first time that can still be planned stays behind.
- The demo week has fixed dates, so it is always planned whole and never over.
- An explicit Alternative Proposal request keeps the inputs unchanged, sends
  the prior proposal as a comparison reference, and requires at least one moved
  placement while preserving every hard constraint.
- Display a diff: added, moved, removed, and newly unscheduled blocks.
- Replace the accepted plan only after explicit student approval.

## Tradeoff output

The MVP does not search an unlimited solution space. It reports small, evidence-based tradeoffs derived from reason codes:

- Additional minutes needed before a deadline
- Lower-priority work that could be deferred
- Reserve time required to fit Must work
- Soft preference that would need relaxation
- Load skew that deadlines or limited eligible days make unavoidable
- Fixed conflict requiring direct student action

Claude may place and explain immutable required blocks, but cannot create a
task, change block duration or priority, choose unavailable starts, bypass
validation, or accept a plan.

## Required tests

- Fixed events never overlap generated blocks
- Must tasks are placed before lower priorities
- Non-splittable tasks remain contiguous
- Split blocks meet the minimum size
- No block occurs after its task deadline
- Reserve is protected unless required for Must work
- Impossible Must work produces Infeasible, and Must work that can wait does not
- Identical input produces an identical Local Plan
- Flexible work is spread across eligible dates before time-of-day preferences
- Early Bird and Night Owl settings shift work without violating availability
- An invalid Claude schedule never replaces the plan on screen
- Timezone and daylight-saving boundaries are handled consistently
- Unconfirmed estimates are rejected
