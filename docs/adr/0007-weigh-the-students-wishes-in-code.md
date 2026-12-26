# ADR 0007: Weigh the student's wishes in code

- **Status:** Accepted
- **Date:** 2026-12-24
- **Extends:** ADR 0003 and ADR 0006

## Context

An AI plan was held to the local plan's busiest day and spread, so it could move blocks around but hardly ever be better in a way that a student cares about. What a student would like, such as a light Friday, was nowhere in LoadLens. Only words can say it, and only a model can read them.

## Decision

The student writes what they would like of a plan. The model reads the wishes out of the words, each with the passage that says it, and places the work. LoadLens measures.

- **There are few kinds of wishes, and each has a measure:** a light or free day, no work before or after a time, and a time of day for a task. The measure is minutes of work against the wish. Everything else is of the kind `other`, which counts for nothing and which the student is told.
- **A wish is a Soft Preference.** Deadlines, study hours, events, the length of the work and the reserve hold as before.
- **An AI plan may not serve the wishes worse than the local plan.** One that serves them better may make the busiest day up to 2 hours busier, as the owner chose. Any other plan keeps to the local plan's bounds. The local plan is the one that the student has, and a day's work includes what has started on it.
- **The reading is shown.** The comparison names each wish in the student's words, says what LoadLens measured, and gives the result of both plans.

## Consequences

- The model decides what a wish means, and code cannot tell whether that is right. It can only refuse a passage that is not in the text, a day that is not left to plan and a task that does not exist. That is why the reading is on screen.
- A model that reads a wish into words that hold none could make a day busier than the local plan does, by 2 hours at most.
- The local scheduler does not know the wishes, so without a model there is no field for them.
- A week can be too full for a wish. LoadLens then looks for a plan that comes nearer itself, and says when it finds none (R3).
- A new kind of wish needs a measure, a sentence for the student, and a line in the prompt.
