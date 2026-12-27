# Live check of the AI features, December 26, 2026

`scripts/live-check.ts` sends made-up weeks through the built worker to the real Claude API, with the
settings that LoadLens ships. The owner approved up to 5 US dollars for it, and both runs together
cost 2.46. In both, `claude-opus-5-5` answered every request and ended with `end_turn`. There was no
error, no cut-off answer and no warning in the server's log.

## Phase 7's code

Commit `7f786c1`, 77 seconds, 1.04 dollars. "From the cache" is a part of "Tokens in".

| Feature | Effort | Requests | Result | Time | Tokens in | From the cache | Tokens out | Cost |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |
| Task draft | low | 1 | A draft of 180 minutes, without its deadline | 4.0 s | 1,348 | 0 | 317 | $0.013 |
| Syllabus | medium | 1 | All 6 deadlines and nothing else | 10.3 s | 1,579 | 0 | 787 | $0.023 |
| Plan with AI | medium | 2 | Both valid at the first attempt, 12 blocks each | 19.0 s, 20.7 s | 62,229 | 6,963 | 4,410 | $0.318 |
| Coach | low | 28 | 30 of 30 cases, two of them simulated failures | 2.2 s (median) | 220,281 | 68,900 | 2,993 | $0.687 |

What it says:

- An AI plan takes half as long as with phase 1's code, about the 20 seconds that are the aim, and
  costs 16 cents instead of 25. The model no longer writes texts (ADR 0006).
- A Coach message costs 2.5 cents instead of 4. Nearly a third of what it sends came from the cache,
  and the answers are half as long. The first three ran at the same time, so each of them filled the
  cache itself.
- The API accepts every schema as LoadLens sends it now, with `fallbacks: "default"`.
- Claude read both parts of "Keep Friday free, and no work after 8 PM." as they were meant. How much
  work the plan still had against them is not known: the script gave its days and hours in UTC,
  which hides an evening. It gives them by the student's clock since, with the minutes that go
  against each wish. LoadLens refuses a plan that is further from the wishes than its own.
- The task draft left out "before Thursday morning". The prompt takes over only what a student says
  outright, and a morning is no time, so the form asks for the deadline.

## The live site

Commit `5ce113e` on the owner's Cloudflare account, with the key that they had just added. The requests
came from the pages in Chromium, as a student sends them, for the demo week. An answer does not say what
it cost. By the table above, the six cost about 0.40 dollars.

| Feature | Result | Time |
| --- | --- | ---: |
| Syllabus | All 6 deadlines and nothing else | 7.7 s |
| Plan with AI | Valid at the first attempt, 4 of 12 blocks moved | 21.7 s |
| Plan with the two wishes above | Valid at the first attempt. Friday is free, and 2 hours stay after 8 PM | 30.1 s |
| Coach, a question about Thursday | An answer with three figures, none of them for Thursday | 6.1 s |
| Coach, a new name for a task | The change that was asked for, then applied and saved | 2.2 s |
| Task draft | A draft of 180 minutes, without its deadline | 4.0 s |

What it says:

- The plan kept the wishes as far as the week allows. Without Friday and the hours after 8 PM,
  LoadLens's own plan has no place for 2 hours of the exam's study time, and the AI plan has just
  2 hours after 8 PM. The page does not say that no plan could do better.
- The Coach cannot say how busy one day is, because it is told no figure for a single day.
- Cloudflare stopped none of the six requests. In the minute with an AI plan, a request took 29 ms of
  computing time at most, since the wait for the model costs none.

## The live site, with phase 8's code

Commit `4fafce5`, on December 27 (UTC), in the same way. Phase 8 answers the three things that the
test above showed. The three requests cost about 0.20 dollars.

| Feature | Result |
| --- | --- |
| Coach, how busy Thursday is and what is most urgent | An answer with the figures of Thursday and the next deadline |
| Coach, a longer task that is due earlier | The change that was asked for, with "Sat, Sep 19, 2:00 PM" on its card |
| Plan with the two wishes above | Valid at the first attempt. The page says "1 of your 2 wishes is met, and LoadLens finds no plan that comes closer." |

## Phase 1's code

The gateway as backlog item G10 describes it, at commit `deaa674`: 65 seconds, 1.42 dollars.

| Feature | Effort | Requests | Result | Time | Tokens in | Tokens out | Cost |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| Task draft | low | 1 | A draft of 180 minutes | 5.8 s | 1,305 | 297 | $0.011 |
| Plan with AI | medium | 1 | Valid at the first attempt, 13 blocks | 37.9 s | 44,251 | 3,864 | $0.254 |
| Coach | low | 28 | 30 of 30 cases, two of them simulated failures | 2.0 s (median) | 257,100 | 6,269 | $1.154 |

A Coach message cost about 4 cents, nearly all of it for the 9,200 tokens that each one sent. Nothing
came from the cache, which this version did not use yet.
