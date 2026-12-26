# Field-ready submission copy

> **A record of the challenge entry.** This page was written in August 2026 for the
> Pathfinders Challenge, whose judging is over. It describes the LoadLens of that time,
> so some of its steps no longer exist. The [README](../../README.md) describes LoadLens
> today.

## Project name

LoadLens

## Category

Category 02 — Overcome Obstacles

## Problem, solution, and impact (about 500 words)

Students are often asked to choose a semester schedule using only course meeting
times. A conflict-free registration screen can still hide an impossible week.
Classes, employment, commuting, meals, assignments, exams, and personal
responsibilities compete for the same limited hours, while most calendars show
where events occur but do not answer whether the work is realistically doable.
The problem becomes more urgent during the semester, when a new deadline or
meeting can turn a reasonable plan into an overloaded one.

LoadLens is a capacity and feasibility planner that helps students build a
semester that fits their lives and then adapt it week by week. Its Course
Planner lets a student compare candidate sections alongside recurring
commitments such as work, sports, lunch, and commuting. The draft calendar
immediately exposes overlaps, tight transitions, lunch pressure, the busiest
day, and workload intensity before registration.

The Weekly Planner combines fixed classes and commitments with flexible work
such as studying, assignments, errands, and exam preparation. Students confirm
duration and priority, select an Early Bird, Flexible, or Night Owl work rhythm,
and receive proposed placements that respect availability, deadlines, splitting
rules, and a capacity reserve. A student can also click an open calendar time,
confirm a task's effort and deadline, and replan around it. LoadLens spreads
flexible work across the week instead of silently concentrating it on one or two
days. Its schedule and continuous workload heatmap make both time conflicts and
cognitive load visible. When the week cannot fit, LoadLens leaves work visibly
unscheduled and reports the exact shortfall instead of presenting false
reassurance.

AI is useful here, but it is not the authority. A connected model can generate
a schedule candidate, explain its tradeoffs, parse a simple task description,
and power the bounded LoadLens Coach. The Coach answers schedule questions and
can propose one personal-calendar change at a time. Every proposed edit shows
the resolved task, current and proposed values, and recalculated conflict and
workload effects. Nothing changes until the student selects Apply, and official
course meetings, Canvas deadlines, and university records remain read-only. A
deterministic validator rechecks every generated placement and rejects invalid
or stale output. The same deterministic scheduler can create a safe plan without
an API key, so provider failure does not trap the student.

The prototype uses clearly labeled mock university and Canvas records while
keeping source adapters ready for a student-provided Canvas calendar feed and,
later, institution-approved OAuth. That makes the concept immediately
demonstrable without pretending to have integrations it does not yet have.
Changes are stored in a lightweight database and remain after refresh.

By separating immovable events from movable work, it also gives students a
concrete way to test alternatives: change a course section, task estimate, or
personal commitment, then immediately see whether the week becomes safer or
merely shifts the pressure elsewhere.

LoadLens could help commuters, working students, student employees, athletes,
caregivers, and first-generation students identify overload before it becomes a
missed deadline or dropped course. At scale, the same capacity view could help
advisors move conversations beyond “these courses do not overlap” to “this plan
is realistically sustainable.” LoadLens is not another calendar: it is a
decision layer that makes hidden workload visible, explains tradeoffs, and keeps
the student in control.

## Working prototype URL

https://loadlens-student-planner.niebhasanneom0.chatgpt.site

## GitHub repository URL (optional)

https://github.com/NiebHasan077/LoadLens

## Demo video link

`[ADD PUBLIC OR UNLISTED VIDEO URL]`
