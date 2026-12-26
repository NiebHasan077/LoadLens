# Live check of the AI features, December 26, 2026

`scripts/live-check.ts` sends made-up weeks through the built worker to the real Claude API, with the
settings that LoadLens ships. The owner approved up to 5 US dollars for it.

## Phase 1's code

The gateway as backlog item G10 describes it, at commit `deaa674`. Every one of the 30 requests was
answered by `claude-opus-5-5` and ended with `end_turn`. There was no error, no cut-off answer and no
warning in the server's log.

| Feature | Effort | Requests | Result | Time | Tokens in | Tokens out | Cost |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| Task draft | low | 1 | A draft of 180 minutes | 5.8 s | 1,305 | 297 | $0.011 |
| Plan with AI | medium | 1 | Valid at the first attempt, 13 blocks | 37.9 s | 44,251 | 3,864 | $0.254 |
| Coach | low | 28 | 30 of 30 cases, two of them simulated failures | 2.0 s (median) | 257,100 | 6,269 | $1.154 |

What it says:

- A Coach message cost about 4 cents, nearly all of it for the 9,200 tokens that each one sends.
  Nothing came from the cache, which this version did not use yet.
- An AI plan took 38 seconds. The aim is 20.
