# Claude schedule prompt evaluation

> This is the record of prompt versions 1 to 25. Since version 26 the model
> returns only the start of each block. Its explanation, the word rules for it and
> the quality score below no longer exist (`docs/claude-plan-evaluation.md`).

- **Date:** 2026-08-14
- **Model:** `claude-sonnet-5`
- **Scenario:** LoadLens sample week with five flexible tasks
- **Judge:** deterministic schedule validator plus bounded quality score

## Method

Ten cumulative prompt versions were sent to the real Anthropic API. Each version
added one planning or explanation discipline to the prior version. A response
counted as valid only when every returned block passed the same validator used by
the application. Invalid candidates receive no quality score.

| Iteration | Prompt addition | Result | Validator finding |
|---:|---|---|---|
| 1 | Role, authority, structured output | Rejected | Used unavailable time for exam study |
| 2 | Priority and deadline ledger | Rejected | Invalid exam-study split size |
| 3 | Free-window and slot constraints | Rejected | Used unavailable time for exam study |
| 4 | Exact task coverage | Rejected | Invalid exam-study split size |
| 5 | Explicit splitting rules | Rejected | Explanation headline exceeded the original bound |
| 6 | Daily capacity and reserve | Rejected | Invalid algorithms-task split size |
| 7 | Preference, balance, and fragmentation objectives | Rejected | Used unavailable time for algorithms work |
| 8 | Grounded explanation rules | Rejected | Malformed schedule block |
| 9 | Silent arithmetic and overlap self-check | Rejected | Explanation headline exceeded the original bound |
| 10 | Concrete constraint examples | Rejected | Invalid algorithms-task split size |

## Finding and final calibration

The ten-run result was **zero valid candidates**. Structured JSON alone did not
make prompt-only time arithmetic dependable. An interim prompt was calibrated to
start from `safeReferenceBlocks`, but a later Alternative Proposal still
violated the maximum split size for database-exam study. This confirmed that
prompt-only block mutation remained too brittle for an interactive replan.

Two post-suite verification calls were made. The first retained a valid schedule
but exposed the original summary-length bound. After correcting that bound, the
final call passed:

| Valid | Quality | Blocks | Reserve used | Soft-preference violations |
|---|---:|---:|---:|---:|
| Yes | 95 / 100 | 12 | 0 minutes | 2 |

## Interpretation

The evaluation disproved the unsafe assumption that a stronger prompt alone can
reliably calculate a calendar.

## Schedule-generation boundary — 2026-08-17

The bounded-choice design was removed because Claude must generate the schedule,
not compare pre-generated plans. Prompt versions 11–14 progressively separated
LLM judgment from arithmetic invariants:

| Version | Change | Live Sonnet finding |
|---:|---|---|
| 11 | Generator role, JSON contract, and full one-shot example | Block durations did not exactly cover several tasks |
| 12 | Supplied legal duration partitions | Model still resized and omitted blocks |
| 13 | Dynamic schema with one required property per immutable block | Block counts and durations passed; one placement used unavailable time |
| 14 | Per-block legal-start enums plus adaptive low reasoning | Initial and Alternative Proposal both passed on the first call |

Final live verification used `claude-sonnet-5`:

| Request | Valid | Quality | Blocks | Reserve used | Soft-preference violations | Attempts |
|---|---:|---:|---:|---:|---:|---:|
| Initial | Yes | 93 / 100 | 11 | 0 minutes | 4 | 1 |
| Try another plan | Yes | 89 / 100 | 11 | 0 minutes | 4 | 1 |

The alternative response passed while the exact initial Claude schedule was
supplied as `previousPlanBlocks`; the validator rejects equality, confirming
that Alternative Proposal was not static. Claude chose every start time; LoadLens fixed the required work
units, made impossible individual starts unrepresentable, and validated global
overlap, capacity, reserve, and prior-plan difference afterward. The score is an
internal fixture-based regression signal, not a claim of student wellbeing or
academic success.

## Medium-effort iterative calibration — 2026-08-17

After changing `ANTHROPIC_EFFORT` from `low` to `medium`, ten sequential prompt
versions were tested against the live API. Each result was checked by the
production validator and reviewed for explanation grounding and consistency.
The deterministic fallback's two soft-preference violations are the best-known
reference for this fixture.

| Run | Version | Valid | Score | Soft preference | Attempts | Latency | Finding and next tuning |
|---:|---:|---|---:|---:|---:|---:|---|
| 1 | 15 | Yes | 95 | 5 | 1 | 53.6s | Valid, but too many allowed starts and raw timing claims; expose preferred starts and bound evidence. |
| 2 | 16 | Yes | 95 | 2 | 1 | 42.5s | Preference quality reached the reference; remove ISO-heavy prose and invented tradeoffs. |
| 3 | 17 | Yes | 95 | 2 | 1 | Cleaner prose, but headline and reasons contradicted the tradeoff; add a preference ledger audit. |
| 4 | 18 | Yes | 93 | 2 | 1 | Consistent preference claim, but incomplete must-task coverage in the rationale; require a must-task checklist. |
| 5 | 19 | Yes | 95 | 2 | 1 | Covered must tasks, but invented session counts and adjacency; restrict narrative evidence. |
| 6 | 20 | Yes | 93 | 2 | 1 | Concise and grounded, but one unsupported causal phrase remained; constrain tradeoff wording. |
| 7 | 21 | Yes | 95 | 2 | 1 | Strong result, but qualitative load claims remained; scope reasons to validated facts. |
| 8 | 22 | No | — | — | — | 67.4s | Provider returned no usable structured response; consolidate repetitive refinements and add token headroom. |
| 9 | 23 | Yes | 95 | 2 | 1 | Consolidated prompt recovered, but the old one-shot example still encouraged a block count. |
| 10 | 24 | Yes | 95 | 2 | 1 | 59.4s | Full coverage, zero reserve, reference-level preference use, and evidence-bounded prose. |

Final version 24 combines a full one-shot schedule example with a compact
constraint-first calibration. The JSON schema fixes required block identities,
durations, and legal starts; Claude generates the global placement. A final
response scan and deterministic prose validator reject raw timestamps and
unsupported block/session quantifiers. Nine of ten live calls returned valid
schedules; the only failure was provider availability rather than a validator
failure.

A final two-call workflow check generated an initial version-24 plan, passed its
exact blocks back as `previousPlanBlocks`, and requested an Alternative Proposal.
The alternative passed on its first attempt with 11 blocks, score 93, zero
reserve use, and the reference-level two soft-preference violations. Because the
validator rejects an identical block signature, the successful response proves
that “Try another plan” returned a genuinely different valid schedule.

## Opus consistency check — 2026-08-17

The local model was changed to `claude-opus-5` with medium adaptive effort. The
final version-24 prompt was then run five independent times without further
prompt changes, so the trial measures model consistency rather than prompt
iteration.

| Run | Schedule valid | Score | Soft preference | Attempts | Latency | Explanation review |
|---:|---|---:|---:|---:|---:|---|
| 1 | Yes | 95 | 2 | 1 | 53.1s | Grounded and consistent. |
| 2 | Yes | 95 | 2 | 1 | 59.9s | Grounded and consistent. |
| 3 | Yes | 93 | 2 | 1 | 41.3s | Added an unsupported claim that lower-priority work was delayed for must work. |
| 4 | Yes | 93 | 2 | 1 | Referred to a single preference exception even though two blocks were non-preferred. |
| 5 | Yes | 93 | 2 | 1 | Incorrectly claimed every block was preferred and returned no tradeoff. |

Opus schedule generation was fully reliable in this sample: every run produced
11 blocks, scheduled all required minutes, used zero reserve, matched the
fallback's best-known preference result, and passed on the first attempt. Mean
latency was 45.6 seconds.

Explanation consistency was weaker than placement consistency. Two responses
were fully evidence-grounded; three contained at least one unsupported or
contradictory preference statement. The current numeric quality score primarily
measures the validated schedule and keyword grounding, so it should not be read
as proof that every narrative claim is correct. This trial identifies
cross-checking explanation claims against validator-derived preference facts as
the next reliability boundary; it does not justify weakening schedule
validation.
