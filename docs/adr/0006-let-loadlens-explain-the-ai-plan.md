# ADR 0006: Let LoadLens explain the AI plan

- **Status:** Accepted
- **Date:** 2026-12-24
- **Amends:** ADR 0003, which had Claude return its explanation with the plan

## Context

Claude used to return a headline, a summary, reasons and tradeoffs with its placements, and LoadLens gave the plan a quality score. A student who presses **Plan with AI** wants to know what the AI plan does differently, and whether that is better. The text could not say, because the model never saw the local plan's times. LoadLens could not check the text against facts either, only against a list of forbidden words, and that list turned down valid plans for words such as "one". Writing it also took part of a wait of 41 to 60 seconds.

## Decision

The model returns one start for each block and nothing else. LoadLens writes the explanation from two plans that passed the same checks: the AI plan, and the local plan that it took the place of. It shows the numbers of both, and names each block that starts at another time with what that changes. The quality score is gone.

- **The local plan is saved beside the AI plan** (changed in P29). At first the scheduler made it again as of the moment the AI plan was asked for. In the middle of a week that gave a plan that the student had never seen, since the scheduler divides what is left anew: LoadLens then said that blocks had moved which had not, and **Use the local plan** did not bring the old plan back.
- **A block without a clear gain or loss says only that it comes sooner or later.** LoadLens does not guess what the model had in mind.
- **The plan on screen stays until the AI plan has passed every check.** A request that fails changes nothing, also when an earlier AI plan is on screen.

## Consequences

- Every sentence about the plan is reproducible and has a test, and a new kind of reason needs code.
- The model cannot tell the student why it chose a time. When a student's own wishes reach the model, the comparison has to say which of them were met.
- A saved week with an AI plan is a few kilobytes larger, and a change to the scheduler no longer changes what an AI plan from before is held against.
- The server log says how long each AI plan took and why a plan was turned down, by code (`docs/architecture.md`).
