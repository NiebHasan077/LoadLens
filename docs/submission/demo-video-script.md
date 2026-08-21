# LoadLens demo — 2 minutes 15 seconds

This is the primary submission path. The exact interactions and Coach prompts
below were rehearsed against the deployed sample on August 21, 2026.

## Before recording

- Use a 16:9 browser window at 100% zoom and hide personal tabs, bookmarks,
  notifications, the browser console, `.env.local`, and API keys.
- Select **Weekly planner**, use **Reset weekly data**, and select **New
  conversation** in LoadLens Coach. Then select **Course planner** and use
  **Reset course draft**.
- Confirm the Course Planner starts with four selected courses and zero
  conflicts. Confirm Weekly Planner contains **Community volunteering** on
  Saturday from 10:00 AM to 12:00 PM.
- Keep the planning-method control visible when entering Weekly Planner. The
  default is **AI + validation**, but the task-creation step below intentionally
  selects **Local scheduler**.
- Record the model calls, then remove only the waiting time in editing. Do not
  cut away the prompt, returned answer, validated preview, or **Apply** click.
- After exporting, verify the video and prototype links while signed out.

## Timed narration and exact show points

### 0:00–0:14 — The problem

**Say:** “A registration screen can show zero class conflicts and still hide an
impossible week. Students also have work, commuting, meals, assignments, exams,
and personal responsibilities. LoadLens tests whether all of that actually
fits.”

**Show exactly:**

1. Start on the Weekly Planner hero and briefly frame **Weekly feasibility** and
   the four capacity metrics.
2. Select **Course planner** while saying “registration screen.”

### 0:14–0:40 — Plan the semester

**Say:** “Before registration, I can test candidate sections against recurring
commitments. Adding Machine Learning immediately exposes two meeting conflicts.
Removing it restores a conflict-free draft. The same week can also be viewed as
continuous workload intensity, not just event boxes.”

**Show exactly:**

1. In **Candidate sections**, select **Machine Learning**.
2. Point to **Schedule conflicts: 2** and the overlapping blocks; do not leave
   the cursor covering the metric.
3. Deselect **Machine Learning** so **Schedule conflicts** returns to **0**.
4. Point briefly to **Common weekly tasks**, which supports commitments such as
   commute, lunch, sports, and campus work.
5. Select **Workload heatmap**, sweep across its continuous intensity legend,
   then return to **Schedule**.

### 0:40–1:12 — Adapt the current week and add work from the calendar

**Say:** “During the semester, the Weekly Planner combines fixed commitments
with flexible work. I can use AI-generated plans, or switch to the deterministic
local scheduler, which needs no API key. Here I click an open calendar time,
describe new work, and LoadLens rebuilds the week around its duration and
deadline.”

**Show exactly:**

1. Select **Weekly planner**.
2. Change **Planning method** from **AI + validation** to **Local scheduler**.
   Pause on the helper text **Local works without AI**.
3. In the weekly calendar, click the open **Sunday, 4:00 PM** cell.
4. In **Add task and replan**, enter **Prepare demo slides** as the task name.
5. Keep the prefilled **Earliest start: Sunday 4:00 PM**, **Deadline: Sunday
   9:00 PM**, **Duration: 60 minutes**, **Priority: Should do**, and **Can be
   split: No**.
6. Select **Confirm task and replan**. Point to the new task and the refreshed
   capacity map. This local replan should complete without a model call.

### 1:12–1:58 — Bounded AI with deterministic safety

**Say:** “AI makes the planner easier to question and edit, but it is not the
correctness layer. The Coach receives the current saved schedule, while
deterministic code owns permissions, conflicts, workload effects, and the final
write. Read-only questions answer immediately after validation; changes remain
proposals until I apply them.”

**Show exactly:**

1. Select **Ask LoadLens**, then **New conversation** if any rehearsal remains.
2. Paste this exact read-only prompt:

   > What is my busiest day?

3. Show the concise answer and its **Validated schedule facts** card. With the
   rehearsed local plan and added task, the expected busiest day is **Tuesday**.
4. Paste this exact one-item change request:

   > Move Community volunteering to Sunday from 11:00 AM to 1:00 PM.

5. After cutting the model wait, show the complete **Validated change preview**:
   **Community volunteering**, the Saturday-to-Sunday before/after values,
   workload effects, and **Apply / Edit / Cancel**.
6. Select **Apply** and show the block on Sunday. Emphasize that nothing moved
   before this click.

### 1:58–2:15 — Impact and close

**Say:** “LoadLens turns hidden workload into an honest capacity decision. It
shows breathing room, unscheduled required work, and load balance instead of
offering false reassurance. Every item keeps its source visible, so mock
university and Canvas data are never confused with personal plans. That helps
students—and eventually advisors—catch overload before it becomes a missed
deadline or dropped course.”

**Show exactly:**

1. Close the Coach and point across **Weekly breathing room**, **Must-do
   unscheduled**, and **Workload balance gap**.
2. Toggle once to **Workload heatmap** to show how the applied change fits the
   complete week.
3. End on the **Transparent sources** legend or, if scrolling would cost too
   much time, the visible **Sample data** badge and LoadLens logo.

## Rehearsed results and recovery

- `What is my busiest day?` returned a grounded answer with a **Validated
  schedule facts** card.
- `Move Community volunteering to Sunday from 11:00 AM to 1:00 PM.` returned a
  valid one-item preview with **Apply**, **Edit**, and **Cancel**, and applying
  it moved the block to Sunday.
- If the Coach provider is unavailable during recording, do not improvise a new
  prompt. Record the Course and Weekly Planner sections using **Local
  scheduler**, restore the provider, select **New conversation**, and record the
  two Coach calls as a separate take. The local scheduler, manual planner,
  heatmaps, and validation remain usable without an API key.

## Hosting

Upload the edited video as unlisted or public to Loom, YouTube, Vimeo, or another
host accepted by the form. Confirm that a signed-out viewer can play it without
requesting access.
