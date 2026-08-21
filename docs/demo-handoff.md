# LoadLens MVP demo and operator handoff

## One-sentence pitch

LoadLens turns classes, deadlines, and personal commitments into a validated
capacity plan, then lets a student understand or safely adjust that plan in
natural language without giving the model authority over the calendar.

## What the demonstration must prove

1. LoadLens is a capacity and feasibility product, not merely another calendar.
2. Weekly Planner supports during-semester work; Course Planner supports
   start-of-semester schedule selection.
3. Claude interprets language and can generate a candidate schedule, but
   deterministic code owns constraints, permissions, impact, and validation.
4. No Coach modification occurs before the student presses **Apply**.
5. Official university and imported Canvas records remain read-only.

## Pre-demo checklist

- Start from the LoadLens project and open the local application.
- Keep the Anthropic key only in `.env.local`; never show that file on screen.
- Use `~anthropic/claude-sonnet-latest` through OpenRouter at medium effort for
  the Coach. The full-plan generator
  may use its separately configured model.
- Confirm both planners display **Sample data**.
- Use **Reset weekly data** and **Reset course draft** if a previous rehearsal
  changed the demo fixtures.
- Open **New conversation** in each planner if a rehearsal is still visible.
- Confirm the Weekly sample contains **Groceries** and the Course sample contains
  **Data Structures** before beginning.

## Two-and-a-half-minute judge flow

| Time | Action | Expected result | Suggested narration |
| --- | --- | --- | --- |
| 0:00 | Open Weekly Planner. Point to the verdict and four metrics. | The student sees feasibility before calendar detail. | “A calendar can look open while the work required before deadlines still does not fit. LoadLens makes that hidden capacity visible.” |
| 0:20 | Toggle Schedule and Workload Heatmap. | Both views use weekdays as columns and time vertically; intensity is continuous. | “Schedule answers when; the heatmap answers where the week will feel heavy.” |
| 0:35 | Use the contextual card’s **Ask LoadLens** action and send `What is my busiest day?` | Coach answers from current validated planner facts. | “Opening this card makes no AI call. OpenRouter is contacted only when the student sends the question.” |
| 0:55 | Select **Groceries**, open Coach, and send `Rename Groceries to Weekly grocery run and make it 90 minutes.` | One proposal identifies Groceries and shows current/proposed fields, impact, warnings, Apply, Edit, and Cancel. | “Claude interpreted one bounded request. LoadLens independently resolved the item, checked permissions, cloned the state, replanned, and calculated these effects.” |
| 1:25 | Press **Apply**, wait for the saved indicator, then press **Undo last change**. | The planner changes only after Apply, replans, persists through the existing snapshot path, and then returns to Groceries. | “The student—not the model—authorizes the write. Undo is also deterministic and intentionally one step.” |
| 1:50 | Switch to Course Planner, open **Data Structures**, choose **Ask LoadLens about this**, and send `Move Data Structures to 10:00 AM.` | Coach returns a read-only Limitation and makes no change. | “Official registration records can be explained, but they cannot be conversationally edited.” |
| 2:15 | Close the drawer and point to the course draft and its heatmap. | Normal planner controls remain usable. | “If Claude fails, planning still works. The model is a bounded interface; it is never the correctness layer.” |

## Optional thirty-second ambiguity proof

Start **New conversation**, clear any selected calendar item, and send:

> Move it later.

The expected result is Clarification. LoadLens must not guess which item “it”
means or what “later” means. Do not use this optional step if the primary demo
is running long.

## Responsibility boundary

| Actor | Owns | Does not own |
| --- | --- | --- |
| Student | Task estimates, priorities, Apply/Cancel, plan acceptance | Provider validation or conflict calculation |
| Claude full-plan generator | Candidate placements and bounded plan-review prose | Acceptance, hard constraints, final feasibility |
| Claude Coach | Intent classification, target suggestion, concise language | Permissions, impact values, mutation, persistence |
| LoadLens deterministic code | Legal starts, feasibility, permissions, target verification, cloned preview, impacts, stale-state rejection, fallback, Undo | Student approval |
| D1 snapshot store | Applied planner state for the anonymous browser | Coach transcript, pending preview, selected chat target, Undo state |
| Mock university/Canvas adapters | Labeled demo records | Production institutional integration |

## Five response states to recognize

- **Answer:** grounded in current deterministic facts.
- **Clarification:** required when the target or requested value is ambiguous.
- **Coach Change Proposal:** one validated item with before/after and impact.
- **Limitation:** protected, batch, broad, unrelated, or unsupported request.
- **Error:** provider/configuration/structured-output failure; no calendar change.

## Recovery and reset

- A failed Coach request is safe: close the drawer and continue with normal
  calendar controls. There is no automatic Opus retry.
- If a proposal becomes stale because the calendar changed, discard it and send
  the request again against the new state.
- **New conversation** clears only the active planner transcript. It does not
  change or reset the calendar.
- **Reset weekly data** restores the Weekly sample. **Reset course draft**
  restores Course selections and personal commitments.
- Refresh clears Coach conversations, pending previews, selections, and Undo,
  while already applied planner edits remain saved.

## Known MVP limitations

- University and Canvas data are mock adapters, not live integrations.
- The Coach handles one item per proposal and is not a general student chatbot.
- A Weekly Flexible Task has constraints rather than an authoritative displayed
  start. Changing it triggers replanning; the Coach cannot directly drag a
  generated Scheduled Task Block to an exact time.
- A recurring Course commitment is changed as one item. The MVP cannot change
  only one occurrence of a multi-day commitment.
- Coach conversations and Undo are intentionally not persisted or synced.
- There is no voice input, file upload, screenshot analysis, web search, or
  conversational course enrollment.
- Anonymous-browser D1 snapshots are not account-backed or cross-device.
- The mock-data MVP omits a disclosure/consent workflow. That decision must be
  revisited before sending real student records to any model.

## Likely judge questions

**Why use an LLM at all?**  
It reduces the friction of expressing a scheduling question or one change and
can propose full-plan placements. Deterministic code still decides whether the
result is legal, feasible, current, and writable.

**How is this different from Google Calendar?**  
A calendar records events. LoadLens combines fixed events with the duration and
deadline of flexible work, protects reserve, measures load distribution, keeps
unplaceable work visible, and explains feasibility before the student commits.

**Can Claude change an official class or Canvas deadline?**  
No. The active context marks protected records read-only and the server checks
that permission again after model output.

**What prevents a hallucinated or stale change?**  
Strict structured parsing, stable item IDs, one-target validation, allowlisted
fields, deterministic impact recomputation, and a state fingerprint rechecked
immediately before Apply.

**What happens when the AI provider is unavailable?**
The Coach returns a concise Error and performs no mutation. Manual entry,
course analysis, heatmaps, persistence, and the deterministic fallback planner
remain available.

**Does the app store the conversation?**  
No. Each planner retains at most twenty messages only while the page is open.
The saved planner state never includes Coach messages.

## Evidence and final checks

- [30-case Coach evaluation](./evals/loadlens-coach-eval-v1.md)
- [Coach implementation and testing plan](./loadlens-coach-implementation-plan.md)
- [Architecture decision: confirmed one-item actions](./adr/0004-require-confirmed-one-item-coach-actions.md)
- [Product definition](./product.md)

Before a competition build, run the documented verification suite from the
project README. The current acceptance baseline is 76 unit tests, two rendered-
page checks, a successful production build and lint pass, and 30/30 Coach
evaluation cases. The 2026-08-20 browser audit also covered grounded Weekly
answers, official-course refusal, one-item Apply and Undo in both planners, and
safe clarification after a previously selected commitment was deleted.
