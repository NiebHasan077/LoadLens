# Live check of the Coach, December 28, 2026

Phase 11 changed what the Coach is told more than any phase before: it takes an estimate for a deadline,
changes one, and tells a class that is canceled once from one that is over for good. None of that had met
the real model. So `scripts/live-check.ts` sent the whole evaluation to the Claude API, with made-up weeks
and the settings that LoadLens ships, and then once more what the first round had led to correct. Every
case passed in both rounds. They took 1.47 of the 2 US dollars that the owner had approved. (The date is in
UTC. In Chicago it was the evening of December 27.)

| Round | Commit | Instructions | Requests | Result | Time (median) | Tokens in | From the cache | Tokens out | Cost |
| --- | --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| First | `f8c6030` | v19 | 80 | 82 of 82 cases, two of them simulated failures | 1.3 s | 1,111,209 | 1,029,685 | 9,676 | $0.801 |
| Second | `8840995` | v20 | 54 | 54 of 54 cases | 1.7 s | 779,641 | 698,831 | 6,694 | $0.673 |

`claude-opus-5-5` answered every request, with low effort. There was no error, no cut-off answer, no second
attempt and no warning in the server's log. "From the cache" is a part of "Tokens in".

## What the first round showed

- **Claude takes an estimate as the student means it.** "About 3", "3, in one piece", "two hours of reading and
  90 minutes of writing" and "an hour more" became the right length. When the student gave none, or asked how
  long the work takes, Claude asked for the hours and suggested no number.
- **It tells apart what a student means by canceled.** A class that does not take place this time is canceled
  for the week, one that the student dropped is deleted, and so is a meeting that happens once. Of a shift on
  two days, it asked which one.
- **Work that was half done stays out of its hands.** It said where the student enters how much they did.
- **The day with the most work is right.** The correction A8 of phase 9 had not met the real model before.
  "Which day has the most flexible work?" got Wednesday.
- **Two of the 29 answers said something wrong all the same.** Each was held against its week by hand. The
  numbers, days and rows of all of them were right, and every case had passed. After a canceled shift Claude
  wrote "so that afternoon is open", although LoadLens had planned work into a part of it. And it put work at
  9 AM and at 7 PM "around dinner".
- **One refusal sent the student to the wrong place.** To delete a class that their calendar brought, it named
  the calendar. The planner can do that too, and at once.

Backlog item E15 corrects these three.

## What the second round showed

It asked every question again that gets an answer, what a student says about a week that went otherwise, and
what the Coach must not change. Three of these questions are new, for the three weak spots.

- **All 54 replies are right**, each held against its week by hand again. Sunday has work "in the morning and
  the evening". Of the canceled shift Claude said only that it is canceled. And to "Am I free on Wednesday
  afternoon, now that my office hours are canceled?" it wrote that a part of it is free, and that the student
  also studies for the exam then.
- **A student reads where to delete what their calendar brought:** they open it in the planner and delete it
  there. That holds for a class and for a task.
- **LoadLens kept every sentence** in both rounds. None named a number or a day that the rows below it did not
  show.

A round that passes does not rule out a wrong sentence later, because Claude words each answer anew. So since
E15 a sentence that calls a time free gives way to a plain one when the rows below it do not show that day.
Whether the rest of a sentence is true, no code can tell. The rows are right in every case.
