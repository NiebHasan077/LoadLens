# LoadLens MVP demo and operator handoff

## One-sentence pitch

LoadLens turns classes, deadlines, and personal commitments into a validated
capacity plan, then lets a student understand or safely adjust that plan in
natural language without giving the model authority over the calendar.

## What the demonstration must prove

1. LoadLens is a capacity and feasibility product, not merely another calendar.
2. Weekly Planner supports during-semester work; Course Planner supports
   start-of-semester schedule selection.
3. A connected model interprets language and can generate a candidate schedule,
   but deterministic code owns constraints, permissions, impact, and validation.
4. No Coach modification occurs before the student presses **Apply**.
5. Official university and imported Canvas records remain read-only.

## Pre-demo checklist

- Start from the LoadLens project and open the local application.
- Keep the OpenRouter key only in `.env.local`; never show that file on screen.
- Use `google/gemini-3.7-flash` at low effort for full-plan generation and
  the same model at medium effort for the independently configured Coach.
- Use **Reset weekly data** and **Reset course draft** if a previous rehearsal
  changed the demo fixtures.
- In the Weekly Planner, choose **Load demo week**. It shows on an empty week.
- Confirm both planners display **Sample data**.
- Open **New conversation** in each planner if a rehearsal is still visible.
- Confirm the Weekly sample contains **Community volunteering** and the Course
  sample contains **Data Structures** before beginning.

## Rehearsed 2:15 judge flow

| Time | Action | Expected result | Suggested narration |
| --- | --- | --- | --- |
| 0:00 | Frame the Weekly feasibility summary, then open Course Planner. | The problem starts with hidden capacity, not calendar cosmetics. | “A conflict-free registration screen can still hide an impossible week once work, travel, meals, deadlines, and personal responsibilities are considered together.” |
| 0:18 | Select **Sports** under **Common weekly tasks**, show its Tuesday/Thursday 4:00–5:30 PM recurrence and Moderate workload, then press **Add task**. | **Afternoon sports** appears as a recurring personal commitment beside the selected courses. | “The semester draft includes recurring life commitments, not only course meetings, and a common task can be added in seconds.” |
| 0:28 | Select **Machine Learning**, point to **Schedule conflicts: 2**, then deselect it. | The draft responds immediately and returns to zero conflicts. | “Candidate sections are tested against the complete draft before registration, so a conflicting choice is visible immediately.” |
| 0:37 | Toggle Course Planner to **Workload heatmap**, then back to **Schedule**. | Continuous intensity exposes load beyond meeting overlap. | “The same draft becomes a continuous intensity map, revealing when the semester will feel heavy even without a direct overlap.” |
| 0:43 | Open Weekly Planner and select **Local scheduler**. | The UI states **Local works without AI**. | “For the current week, I can choose an AI-generated plan or the deterministic scheduler, which remains fully usable without an API key.” |
| 0:51 | Click Sunday 4:00 PM, name the task **Prepare demo slides**, keep the prefilled 9:00 PM deadline and 60-minute duration, then confirm. | The task form closes and the local scheduler replans the week immediately. | “I can add work directly from an open calendar cell, describe its effort and deadline, and rebuild the complete week around the new demand.” |
| 1:10 | Open Coach and send `What is my busiest day?` | A grounded answer includes **Validated schedule facts**; the rehearsed result is Tuesday. | “The model makes a natural-language question easy, but its answer is grounded in metrics recalculated from the current saved schedule.” |
| 1:21 | Send `Move Community volunteering to Sunday from 11:00 AM to 1:00 PM.` | A one-item preview shows Saturday versus Sunday, workload effects, and Apply/Edit/Cancel. | “The AI interprets one bounded request, while LoadLens independently resolves the item, enforces permissions, and validates every workload effect.” |
| 1:36 | Press **Apply**. | Only now does the calendar move the event to Sunday. | “The proposed change stays separate from the calendar until the student reviews the before-and-after values and explicitly presses Apply.” |
| 1:43 | Close Coach, point to breathing room, unscheduled Must work, load balance, then the heatmap and source labels. | The close connects individual safety to transparent student and advisor decisions. | “LoadLens makes overload, breathing room, balance, and data provenance visible, helping students compare a semester and safely adapt the week before pressure becomes failure.” |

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
| Connected full-plan model | Candidate placements | Acceptance, hard constraints, final feasibility |
| Connected Coach model | Intent classification, target suggestion, concise language | Permissions, impact values, mutation, persistence |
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
- **Reset weekly data** returns to the current week, where **Load demo week**
  restores the Weekly sample. **Reset course draft** restores Course selections
  and personal commitments.
- Refresh clears Coach conversations, pending previews, selections, and Undo,
  while already applied planner edits remain saved.

## Known MVP limitations

- The demo week's university and Canvas data are samples, not live integrations.
  A student's own week can take their Canvas calendar or a calendar file.
- The Coach handles one item per proposal and is not a general student chatbot.
- A Weekly Flexible Task has constraints rather than an authoritative displayed
  start. Changing it triggers replanning; the Coach cannot directly drag a
  generated Scheduled Task Block to an exact time.
- A recurring Course commitment is changed as one item. The MVP cannot change
  only one occurrence of a multi-day commitment.
- Coach conversations and Undo are intentionally not persisted or synced.
- There is no voice input, file upload, screenshot analysis, web search, or
  conversational course enrollment.
- A plan belongs to one browser unless the student signs in, which needs a Google
  client of LoadLens's own.
- LoadLens asks before it first sends a student's data to a model, so the first
  use of an AI feature in a new browser shows the AI Notice. Choose **Turn on AI**
  before the demo starts.

## Likely judge questions

**Why use an LLM at all?**  
It reduces the friction of expressing a scheduling question or one change and
can propose full-plan placements. Deterministic code still decides whether the
result is legal, feasible, current, and writable.

**How is this different from Google Calendar?**  
A calendar records events. LoadLens combines fixed events with the duration and
deadline of flexible work, protects reserve, measures load distribution, keeps
unplaceable work visible, and explains feasibility before the student commits.

**Can the AI change an official class or Canvas deadline?**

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
project README. The current acceptance baseline is 91 unit tests, two rendered-
page checks, a successful production build and lint pass, and 30/30 Coach
evaluation cases. The August 21 browser rehearsal also covered the exact
calendar-click task, grounded busiest-day question, Community volunteering
preview, and Apply path used in the submission video.
