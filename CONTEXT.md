# LoadLens Planning

LoadLens models whether a student's academic and personal obligations can fit within limited time. This glossary defines the language used consistently in product documents and future code.

## Schedule inputs

**Fixed Event**:
An obligation with a required start and end time, such as a class, work shift, exam, or appointment.
_Avoid_: Task, block

**Cancelled Class**:
A class or work shift that does not take place in one week, while the week after has it again. The planner lists it until that week is over, and the student can put it back.
_Avoid_: Deleted class, skipped event

**Routine Template**:
A repeated personal commitment rule, such as a weekday commute or meal, expanded into Fixed Events within the Planning Horizon.
_Avoid_: Daily task, recurring task

**Routine Instance**:
A concrete Fixed Event generated from a Routine Template for one date or campus visit.
_Avoid_: Routine Template, Flexible Task

**Routine Exception**:
A student-edited Routine Instance that overrides its template for that occurrence only.
_Avoid_: Template change, task edit

**Flexible Task**:
Work with a required duration and deadline but no predetermined start time, such as studying or completing an assignment.
_Avoid_: Event, to-do

**Imported Item**:
A fixed event or flexible-task draft received from an external source, such as Canvas, a syllabus or a university schedule feed.
_Avoid_: Synced task

**Offer**:
What a calendar or a syllabus gives the student to take or leave out: the events of one title, a deadline, an all-day entry, a new time for something imported before, or the news that its calendar has it no longer.
_Avoid_: Suggestion, match

**Syllabus Reading**:
The deadlines that an AI model finds in the text of a syllabus, each one checked by LoadLens against that text before the student sees it as an Offer.
_Avoid_: Syllabus import, parsing

**Canvas Calendar Link**:
The private address under which Canvas gives a student's calendar to whoever has it. The database keeps it encrypted, and no page shows it again.
_Avoid_: Feed URL, subscription

**Daily Look**:
The planner's own check, once a day, whether a connected Canvas calendar holds something new for the current week, or has lost something that the week has from it. It only tells the student; nothing enters or leaves the week by itself.
_Avoid_: Sync, auto-import

**Task Estimate**:
The student-confirmed duration and splitting rules required before a flexible task can be scheduled.
_Avoid_: AI prediction

**Availability Window**:
A period during which the student permits flexible work to be scheduled.
_Avoid_: Free time

## Planning rules

**Hard Constraint**:
A boundary a valid plan may not violate, such as a fixed event, deadline, protected meal, or unavailable time.
_Avoid_: Preference

**Soft Preference**:
A scheduling desire that may be sacrificed when necessary, with the tradeoff disclosed to the student.
_Avoid_: Constraint

**Work Rhythm**:
A student's preferred time of day for flexible work: Early Bird, Flexible, or Night Owl. It is a Soft Preference and never expands Availability Windows or overrides deadlines.
_Avoid_: Student type, chronotype diagnosis

**Wish**:
One thing that a student says, in their own words, that they would like of a week's AI Plan, such as a light Friday. It is a Soft Preference: LoadLens measures the work that goes against it and never breaks a Hard Constraint for it.
_Avoid_: Constraint, instruction, goal

**Daily Flexible Load**:
The total duration of Scheduled Task Blocks placed on one local date. Fixed Events are excluded because they cannot be redistributed by planning.
_Avoid_: Total workload, busyness

**Load Balance**:
The distribution of Daily Flexible Load across eligible dates, described by its peak and spread after hard constraints and deadlines are satisfied.
_Avoid_: Equal days, wellness score

**Priority**:
A student-assigned importance level: Must, Should, or Could. Priority affects placement and what may remain unscheduled.
_Avoid_: Urgency

**Capacity Reserve**:
A protected share of otherwise available time kept open for delays, breaks, and estimation error.
_Avoid_: Free time, slack

**Planning Horizon**:
The bounded period over which LoadLens evaluates and schedules work.
_Avoid_: Calendar range

**Week Handover**:
The step from a saved week that is over to the week that follows it, with what comes along and what stays behind. Its Started Work counts as done, also after it, until the student says that they did not do it.
_Avoid_: Rollover, migration, week reset

**Next Week**:
The week after the current one, planned before it starts. It is saved beside the current week and takes its place once that one is over.
_Avoid_: Upcoming week, future week, second week

**Setup Guide**:
The steps that take a student from an empty current week to a first plan: calendar, classes and shifts, work rhythm, first task.
_Avoid_: Onboarding, tour, wizard

**Planner Copy**:
A file that holds what one planner saves. The student keeps it and can load it again, also in another browser.
_Avoid_: Export, backup, calendar file

## Plan outputs

**Local Plan**:
The plan that LoadLens's own scheduler makes, without a model. It is on screen from the start, and stays there when an AI plan fails. An AI Plan that takes its place keeps it, so that the two can be compared and the student can go back.
_Avoid_: Fallback plan, baseline, draft plan

**Claude Candidate Plan**:
An LLM-returned arrangement that is not eligible for student review until deterministic validation succeeds.
_Avoid_: Proposed Plan, accepted schedule

**AI Plan**:
A Claude Candidate Plan that has passed every scheduling validator and is therefore a Proposed Plan.
_Avoid_: Claude plan, smart plan, optimized plan

**Proposed Plan**:
A Local Plan or an AI Plan that has passed every scheduling validator and awaits student review.
_Avoid_: Schedule

**Alternative Proposal**:
A new Proposed Plan requested from unchanged inputs because the student prefers a different valid arrangement.
_Avoid_: Recalculation, accepted-plan replacement

**Accepted Plan**:
The most recently student-approved arrangement of scheduled task blocks.
_Avoid_: Final plan

**Scheduled Task Block**:
A placement of all or part of a flexible task at a specific time in a proposed or accepted plan.
_Avoid_: Event

**Started Work**:
The Scheduled Task Blocks that have already begun. They count as done until the student says that they did not do a block, or only a part of it, and a replan leaves them where they are and plans only the rest of each task.
_Avoid_: Completed task, progress, past plan

**Unscheduled Work**:
Flexible-task duration that the engine cannot place without breaking planning rules.
_Avoid_: Backlog

**Waiting Work**:
Unscheduled Work that can still be done after the week, before its deadline. It is shown, and does not count against the week's Feasibility State.
_Avoid_: Backlog, overflow, deferred work

**Feasibility State**:
An explainable classification of a plan as Feasible, At Risk, or Infeasible. It says whether the work fits, and a sacrificed Soft Preference does not count against it.
_Avoid_: Wellness score, productivity score

**Verdict**:
What LoadLens says of a week: its Feasibility State, as far as that is known. A plan leaves out the deadlines without a Task Estimate, so a week that fits does so only so far while it has one, and nothing is known yet of a week without work or events of the student's own.
_Avoid_: Status, result

**Tradeoff**:
A disclosed sacrifice or change that would improve feasibility, such as consuming reserve time or deferring lower-priority work.
_Avoid_: Recommendation

**Plan Review**:
A concise account of how a Proposed Plan fits the student's week, including feasibility, Load Balance, honored Soft Preferences, and disclosed Tradeoffs.
_Avoid_: Why this plan, scheduling decision, approval

**Plan Comparison**:
What LoadLens finds when it holds an AI Plan against the Local Plan that it took the place of: the numbers of both, how far each meets the student's Wishes, whether LoadLens finds a plan that comes nearer to them, and each Scheduled Task Block that starts at another time, with what that changes. No model writes any of it.
_Avoid_: AI explanation, rationale, quality score

## Data and AI

**AI Notice**:
What a student reads before LoadLens first sends their data to an AI model: what each AI feature sends, who receives it, and how long they keep it. Another text or another provider makes another notice.
_Avoid_: Privacy policy, terms, disclaimer

**AI Consent**:
A student's agreement to the current AI Notice, kept by their browser and named by every AI request. Without it LoadLens sends nothing to a model.
_Avoid_: Opt-in, AI setting, permission

**Account**:
What keeps a student's plans and their Canvas Calendar Link for every browser that signs in to it. Google says whose it is, and LoadLens knows it by the ID of the Google account alone.
_Avoid_: User, profile, login

**Sign-in**:
One browser's access to an Account, from the student's return from Google until they sign out, there or everywhere, or for a year after its last visit.
_Avoid_: Session, login

## Conversational planning

**LoadLens Coach**:
A bounded conversational planning interface that explains validated planner state and may prepare one student-confirmable change to an editable item.
_Avoid_: Chatbot, general student assistant, autonomous scheduler

**Coach Session**:
A temporary conversation associated with exactly one planner and discarded when the page refreshes.
_Avoid_: Chat history, saved conversation

**Coach Context**:
The minimized current state of the active planner supplied for one Coach request. It is authoritative over statements in the Coach Session.
_Avoid_: Conversation memory, prompt history

**Resolved Target**:
The single existing editable item that unambiguously matches an update or delete request. A create request defines one new item instead of resolving a target.
_Avoid_: Best guess, inferred item

**Coach Change Proposal**:
A one-item create, update, or delete operation that has passed deterministic preview validation and awaits explicit student confirmation.
_Avoid_: AI action, automatic edit, recommendation

**Coach Response**:
One of five bounded outcomes: Answer, Clarification, Coach Change Proposal, Limitation, or Error.
_Avoid_: Free-form response

**Citation**:
A fact or an item of the Coach Context that an Answer names as what it rests on. LoadLens writes it out below the Answer, with its numbers, dates and times.
_Avoid_: Source, reference

**Undo Opportunity**:
The temporary ability to reverse the last change before another modification is applied: a confirmed Coach Change Proposal, an import, or work that the student said was not done.
_Avoid_: Version history, persistent undo
