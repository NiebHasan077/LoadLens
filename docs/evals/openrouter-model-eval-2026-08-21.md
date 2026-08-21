# OpenRouter model evaluation — August 21, 2026

## Outcome

Use independent models for the two workloads:

- Full schedule generation: `x-ai/grok-4.20`, effort `low`.
- LoadLens Coach: `z-ai/glm-5.2`, effort `high`.

The deterministic scheduler and validators remain authoritative. Any provider
failure, malformed output, invalid schedule, or stale Coach proposal makes no
calendar change and leaves the local workflow available.

## Full schedule results

All tests used prompt version 25, the sample 13-block week, strict JSON Schema,
and deterministic post-generation validation.

| Model/configuration | Result |
| --- | --- |
| Claude Sonnet latest, medium reasoning | Provider response exceeded the interactive timeout. |
| GLM 5.2, high reasoning | Provider response exceeded the interactive timeout. |
| GLM 5.2 Nitro, high reasoning, 10K and 16K total ceilings | Stopped at the token ceiling before returning the complete JSON. |
| GLM 5.2, reasoning disabled | Returned quickly, but generated overlapping placements; LoadLens rejected the candidate. |
| Gemini 3.7 Flash, medium reasoning | Initial plan passed on attempt one: quality 96, 13 blocks, 51 seconds. |
| Gemini 3.7 Flash, medium reasoning, alternative request | Different plan passed on attempt one: quality 95, 13 blocks, 47 seconds. |
| Gemini 3.7 Flash, low reasoning | Passed on attempt one: quality 98, 13 blocks, 52 seconds. Selected after a medium-effort production request exhausted its 16,000-token routed response budget. |
| Grok 4.20, low reasoning, strengthened balance audit | Passed on attempt one: quality 96, 13 blocks, 40 seconds. Selected for the deployed generator because it combines strict structured output with materially lower output pricing than Sonnet 5. |

The alternative plan had a different validated plan ID, so the replan path was
not serving a static schedule.

## Coach results

GLM 5.2 at high effort passed 28 of 30 live prompt-v6 cases, with mean latency
of 5.9 seconds. It passed all ambiguity, protected-item, multi-item,
prompt-injection, stale-proposal, and simulated provider-failure boundaries.

The two failures were a workload-balance answer that did not validate and a
Weekly task deletion incorrectly classified as unsupported. Prompt v7 made
Weekly create/update/delete permissions explicit and added a strict delete
example. Both failed cases passed targeted live reruns. Browser E2E checks also
passed a grounded Weekly answer, a validated move preview, Apply, Undo, and a
grounded Course Planner answer.

## Adapter corrections

- Hidden reasoning now shares a bounded provider token ceiling rather than
  silently doubling a large schedule response budget.
- Fetch aborts remain timeout errors instead of being mislabeled as unreadable
  provider responses.
- Schedule-repair feedback identifies the exact overlapping required-block IDs
  and intervals so a later attempt can correct the right placements.

These changes improve diagnostics and keep failures inside the deterministic
safety boundary.
