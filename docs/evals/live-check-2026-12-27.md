# Live check of the Coach, December 27, 2026

Phase 9 changed what the Coach and the task form are told. So `scripts/live-check.ts` sent both to the
real Claude API again, with made-up weeks and the settings that LoadLens ships. The owner approved up
to 2 US dollars for two rounds, and together they cost 1.28. In both, every case passed and
`claude-opus-5-5` answered every request. There was no error, no cut-off answer, no second attempt and
no warning in the server's log.

## Second round

Commit `6108380`, 48 seconds, 0.60 dollars. "From the cache" is a part of "Tokens in".

| Feature | Effort | Requests | Result | Time (median) | Tokens in | From the cache | Tokens out | Cost |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Task draft | low | 12 | The right deadline in 12 of 12 | 1.3 s | 27,044 | 21,857 | 1,757 | $0.062 |
| Coach | low | 54 | 56 of 56 cases, two of them simulated failures | 1.2 s | 655,065 | 595,994 | 6,457 | $0.539 |

What it says:

- **A chat pays for its week once.** A question whose week is in Claude's cache costs half a cent. In
  the first round, before A6, each one cost 4.3 cents. The first question about a week costs about 5
  cents now, since Claude takes a quarter more to keep it. The 54 questions were about five weeks and
  one course draft, so most of them found theirs in the cache. A chat with one question does not.
- **Claude finds the day that a student means.** "Before Thursday morning", "tonight", "tomorrow" and
  "next Tuesday" became the right deadline. On a Sunday the Coach said that tomorrow is in the next
  week and asked to switch to it, and it told what a Monday that is over had held.
- **LoadLens kept every sentence.** None named a number or a day that the lines below it did not show.
- **One sentence was wrong all the same.** Each one was held against its week by hand. To "Is my
  flexible work balanced across the week?" Claude wrote that Tuesday carries the heaviest day. With its
  events Tuesday is the busiest day, but Wednesday holds the most work. The fact about the most work on
  one day did not say which day that is, and no check compares the meaning of a sentence with the plan.
  Backlog item A8 names the day. The real model has not seen that correction yet.

## First round

Commit `cc6edd9`, 27 seconds, 0.68 dollars, with what was new by then: 7 of 7 task drafts for 0.04
dollars and 15 of 15 Coach cases for 0.64. Each sentence was true. A question cost 4.3 cents, 3.6 of
them for the week, which this phase has made a quarter longer. That is why A6 came before the second
round.
