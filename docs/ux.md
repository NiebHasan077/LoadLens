# User experience

## Design principle

The heatmap is evidence for a decision, not the product's entire output. Each view should answer what fits, what does not, and why.

## Focused UI/UX improvement plan

The MVP should feel like a capacity decision tool, not another calendar. The
interface will stay intentionally small and improve in this order.

### 1. Make the two decisions unmistakable

- **Course planner:** “Can this semester schedule fit?” before registration.
- **Weekly planner:** “Can this week’s work fit?” during the semester.
- Keep these as the only primary navigation choices. Do not add a generic
  dashboard, settings hub, or extra routes until student tests reveal a need.
- Keep the two navigation controls in a fixed center column so their position
  does not shift when status actions differ between planners.

### 2. Put the verdict before the detail

- Lead each view with one plain-language feasibility verdict and its reason.
- Follow it with no more than four decision metrics.
- Translate internal metrics into student language: **Weekly breathing room** is
  available time intentionally left unscheduled for delays, and **Workload
  balance gap** is the difference between the heaviest and lightest planned
  flexible-work days. Once the week is under way, both cover what is still
  ahead, and the notes under them say so.
- Keep the detailed calendar and task controls below that summary so a student
  can understand the situation before editing it.

### 3. Use two calendar modes for two different questions

- **Schedule** answers “What happens when?” with exact events and task blocks.
- **Workload intensity** answers “Where will this feel heavy?” with continuous
  0–255 intensity on the same axes as the schedule: weekdays as columns and
  30-minute intervals running vertically.
- Prototype intensity is calculated from duration multiplied by an effort
  weight: exams and must-do work are highest; classes, work, and meetings are
  mid-range; travel and personal routines are lighter.
- The scale is continuous rather than categorical. Exact scores and contributing
  items are available on hover or keyboard focus, not printed inside every cell.
- Before a production release, validate the default weights with students and
  allow a simple Low / Medium / High effort override. The model must not imply
  that commute or personal time is universally easy.

### 4. Reduce controls and progressive disclosure

- Keep **Add task** beside the calendar controls as the weekly view’s single
  primary creation action.
- Remove demo-only controls such as surprise meeting injection.
- Show an AI Plan and what it moved together; do not require a second action.
  Say in the same card what the AI chose and what LoadLens checked. Feasibility
  remains primary.
- Open forms only when requested and return the student to the updated verdict
  after confirmation.

### 5. Strengthen visual identity without adding decoration

- Use the LoadLens lens-plus-intensity-grid mark consistently in navigation and
  future presentation assets.
- Preserve the calm neutral canvas, dark green decision color, and lime focus
  accent. Reserve orange/red for genuine risk rather than general decoration.
- Use tighter type and spacing in controls, and generous space around verdicts
  and schedules.

### 6. Mobile and accessibility follow-through

- On narrow screens, stack the verdict above metrics and keep the week grid
  horizontally scrollable with day headings visible.
- Preserve the schedule list as the non-visual alternative to the calendar.
- Do not communicate feasibility or intensity through color alone; every
  non-zero heat cell needs an exact accessible label and keyboard focus.
- Validate 200% zoom, keyboard-only task entry, contrast, and screen-reader
  reading order before the competition demo.

### Product validation checkpoints

Test the prototype with at least five students using three tasks: spot the
busiest period, identify why it is intense, and resolve one overload. Track
time-to-answer, incorrect interpretations, and whether students can distinguish
the course-planning and weekly-planning jobs without coaching.

## MVP screen map

The MVP can be implemented as one responsive workspace with four focused regions rather than many routes.

The workspace now exposes two explicit views: **Weekly planner** for the active
semester and **Course planner** for start-of-semester section selection.

### 1. Starting week

- With nothing saved, the Weekly Planner opens on the current week in the
  browser's time zone, from now on, with only the built-in meals; once Sunday's
  study hours are over, it opens on the next week
- While that week is empty, without even a changed meal, the Setup Guide leads to
  a first plan in four steps: import a calendar from Canvas or a file, add the
  classes and shifts that it lacks, choose a work rhythm, and give a task or a
  deadline from the calendar its length. They work in any order, a step ticks once
  the week holds what it is about, and the first open one has the main button. The
  guide stays until the student closes it, loads a copy of a plan or begins another
  week. The verdict beside the title is **Not known yet** while nothing is in the
  week, since an empty week always fits, and while all of its work is deadlines
  without an estimate
- The guide also offers **Load demo week**, as long as the student has put nothing
  of their own into the week. It shows recurring classes, a work shift, protected
  boundaries, and mock Canvas items
- **Sample data** shows only with sample data on screen
- Every imported item carries a visible source label
- When the saved week is over, the planner opens on the current week instead,
  with the classes, the work shifts and what is left of each task that is still
  due; a card names what came along and what stayed behind, and stays, also after
  a reload, until the student closes it. It names each task that is still due and
  has planned time that counts as done, with how long that was, and takes the same
  two answers as a started block: **I did not do it** and **I did only** a part of
  it. What was not done is planned in the new week, with **Undo**. When the card is
  still open as another week begins, the next card asks for that work too
- **This week** and **Next week** above the dates switch between the current week
  and the one after it, which has everything that the planner does for a week. It
  begins with the classes, the work shifts and the work that the current week has
  no time for. When that is nothing, a card offers to import a calendar or to add a
  task. Looking at it saves nothing; the first change does, and the
  current week keeps its plan. Once that week is over, the planned one opens as
  the student left it. The demo week and a week that is over have no switch
- A class or work shift stands in every week until the student deletes it. **Canceled
  this week** in its editor takes it out of one week only. A list below the calendar
  names it until that week is over, with **Put it back**, and the week after has it
  at its usual time
- A class or work shift that comes into this week once next week is planned goes
  into next week too, whether the student adds it, imports it or has the Coach add
  it. One that they delete leaves both weeks. It stays in next week when this week
  still has the same one, as after typing it in twice, and when it is an exam there by
  now. A notice says so. Its **Undo** changes next week back, and after an import both.
  An event that the student only changes stays as it is in the other week
- A student who left from the Course planner comes back to it, and the week that
  is over waits in the Weekly planner until they choose **Start the new week**
- No week shows until the saved one has loaded, turned out not to exist, or
  failed to load

### 2. Estimate Needed inbox

- Lists imported deadlines that lack confirmed duration, the first one first.
  Those due after the next week are folded below them, since a syllabus brings
  the deadlines of a whole term. One from the student's own calendar or syllabus
  starts without a guess and can be removed
- Opens a compact confirmation form:
  - Duration
  - Must/Should/Could
  - Splittable yes/no
  - Minimum block when splittable
- An optional Claude input converts natural language into the same editable fields. When
  the student names a day for the deadline and no hour, the form says which hour LoadLens
  put in, and asks them to check it. A deadline that they do not name stays empty
- Nothing enters scheduling until the student confirms

### 3. Weekly planning workspace

- Monday-to-Sunday time heatmap
- Schedule/workload toggle: exact event blocks or continuous 30-minute effort intensity
- Fixed events and scheduled task blocks use distinct visual treatments
- Reserve remains visually unfilled rather than appearing as unexplained empty space
- Unscheduled work appears in a persistent side panel, which says what of it can
  wait until the week after
- Add Fixed Event and Add Flexible Task actions. The event form takes a title,
  one or more days of the week, a start and an end, a kind and a place, and adds
  one event for each day. An end before the start is on the next day, which the
  form says with the length. The place follows the kind until the student
  chooses one, since an event on campus brings its commutes
- **Import calendar** takes the link to the student's Canvas calendar, or an
  `.ics` file that the browser reads by itself, and lists what the calendar holds
  for the week: events by title with their kind and place, deadlines, all-day
  entries, and what has moved since the last import. It also lists what the week
  has from this calendar and the calendar has no longer. Only what the student ticks
  changes the week. A class that the calendar has again later, or of which it tells only
  this week, is only canceled this week, and when one date of it moves to another week,
  the others stay. The row says so. A canceled class that the calendar has again comes back
  under the student's own name for it. A deadline that the calendar may have under another
  name starts without a tick, and so does a class that is over and has no other date. The
  dialog says why something is not ticked at first, such as
  an overlap, and in the demo week or a week that is over it says what to do first.
  Once the student has decided, a notice at the bottom of the window says how much
  came in, moved or left. Its **Undo** takes all of that back until the next change
- **Read a syllabus** shows only where an AI model is set up. The student chooses
  a PDF or text file, or pastes the text. A file fills the same field, so the
  student sees what the AI will get and can take parts out of it. The AI then
  finds the deadlines, and the dialog lists them with the words of the syllabus
  behind each one. A deadline starts without a tick when those words are not in
  the text or do not settle when it is due, or when the planner may hold the same
  work, and a note says which. A time that the syllabus gives in another zone is
  shown in the student's own, and a note says what it was. A date of another year
  shows its year, here and in the planner. What the student adds waits for an
  estimate, and can be taken back as after an import. **Change the text** goes back
  with the text as it was
- Once Canvas is connected, the button reads **Update from Canvas**, and the
  dialog reads the calendar as it opens. The field names only the school, because
  the rest of the link is private. **Disconnect** deletes it. What the student left
  out, deleted or kept comes back without a tick. When nothing is ticked, **Leave
  these out** says so for the next time too, or **Leave my week as it is** where
  something has moved or is gone
- Once a day, while the student's own current week is on screen, the planner looks
  into the connected calendar by itself. A card above the week names up to three
  things that are new or have moved, and up to three that are gone. **See what is
  new**, or **See what is gone**, opens the dialog with them, and **Not now** ends
  the card until the next day. The card also says when
  the link no longer leads to a calendar. A look that finds nothing, or fails,
  shows nothing
- Replan button after input changes
- “Plan with AI” action that requests an AI-generated plan, which becomes
  “Try another AI plan” while an AI plan is on screen
- **Your wishes for the plan**, folded away above the calendar: a field for what
  the student would like of an AI plan, such as “Keep Friday light”, with what
  LoadLens can plan for and **Plan with these wishes**. It shows only where an AI
  model is set up and work is left to plan, and starts open when something is
  written in it. Each week has its own wishes
- A marker above the calendar for an AI plan: that it is on its way, then how many
  blocks start at another time than in the local plan and how many of the
  student's wishes are met, with **See what moved** and **Use the local plan**.
  When a wish is not met and LoadLens finds no plan that comes closer, it says so
- Work Rhythm control with Early Bird, Flexible, and Night Owl choices
- A compact saved/saving/error indicator and an explicit reset, which returns to
  the current week and asks first when it would delete the student's own weeks;
  when the saved plan does not load, or another version of LoadLens saved it, the
  indicator says so, the planner shows the week it starts with, and nothing is
  saved until a later load succeeds. While changes are not saved, for this or any
  other reason, no sentence on the page says that they are.
  Until a saved week or draft has loaded, its planner offers nothing to change
- When another tab, or another browser with the same account, has saved a newer
  week, a notice that stays in view says that changes here are not saved and offers
  **Load the newer week**. It shows as soon as the student comes back to the page, or
  at their next change there. The Course Planner does the same for its draft
- At the end of both planners, a card offers to **Sign in with Google**, so that the
  student's plans open in every browser they sign in with. **Sign in** in the top bar
  leads to it, and so does the Setup Guide for a student whose week is in an account
  already. Once signed in, the top bar shows the account's address and the card has
  **Sign out**, **Sign out everywhere** and **Delete account**, which asks first. A
  student whose last changes could not be saved is asked before signing in or out,
  and told which planner to save a copy of.
  Where no client for Google is set up, none of this shows
- At the end of both planners, **Save a copy** puts the week, with the next one
  once that is planned, or the course draft in a file, and **Load a copy** opens
  such a file in any browser. It asks first
  when that would replace the student's own work, goes on to the current week
  when the one in the file is over, and says why a file cannot be loaded. A page
  that saves nothing, because its saved week did not load or another tab has a
  newer one, offers only **Save a copy**
- In the current week, the free slots and the task form begin at the next
  quarter hour and move on while the page stays open

Short events use a compact one-line label with the exact time retained in the
accessible name and schedule list.

Every visible calendar block is an edit target. Fixed events expose exact start,
end, category, and location. Flexible-task blocks expose task duration,
priority, splitting, earliest start, and deadline, then trigger replanning.
An event or task that the student entered or imported can be deleted there, one
at a time. A sample item, a meal or a commute cannot.
Editing one generated routine occurrence creates a Routine Exception instead of
changing the entire template. Changing it back to what the template says ends
the exception. No form accepts a task whose deadline is not after its start.

A task that got no time has no block. "What needs attention" names it, with an
**Edit** button that opens the same task editor. Two events that overlap are
named there too, with the time they share and an **Edit** button for each,
since one can hide the other in the calendar. So is a meal that the day's
events leave no time for, which does not count against the plan.

### Start-of-semester course planner

- Common weekly tasks appear before the registration list so they remain visible
  without scrolling through courses
- Candidate sections are selected from a mock registration list that shows five
  course cards before scrolling
- Students can add a weekly task on one weekday or repeat it across several weekdays
- Common-task shortcuts prefill the editable task form; they never silently add
  or assume a final time
- Empty 30-minute calendar spaces are creation targets and prefill the selected
  weekday and a one-hour time range
- Personal commitment blocks open an editor; course blocks open read-only section
  and meeting details because their times come from registration data
- Student-added tasks take part in conflict, occupied-time, lunch, and transition analysis
- The Monday-to-Friday draft updates immediately
- **Reset course draft** goes back to the sample, and asks first when that would delete
  the student's own draft
- Schedule and workload-heatmap views use the same weekday-column/time-row axes
- Conflicts appear both on the schedule and in a text explanation
- Daily occupied-hour bars reveal the busiest day
- Lunch pressure and tight transitions remain visible decision factors
- Work, commute, and other fixed commitments are distinct from selected courses
- Course selections and student-added weekly tasks persist after refresh
- The active Weekly planner or Course planner workspace persists after refresh

### LoadLens Coach interaction

The shared drawer and separate temporary planner sessions are implemented. Both
planners use live server-only interpretation with current calendar context,
deterministic facts and impacts, explicit confirmation, stale-state rejection,
and one-step Undo. Course details can open the Coach for explanation, but
official meeting times remain read-only; personal weekly commitments can be
created, moved, resized, repeated, workload-adjusted, or deleted as one
confirmed item.

- Place **Ask LoadLens** beside calendar controls in both planners
- Open a right-side overlay drawer on desktop and a bottom sheet on mobile
- Keep separate in-memory conversations of at most twenty messages per planner
- Use typed text and contextual prompt chips; do not add voice, files, or web search
- Under an answer, show what it rests on, in LoadLens's words. For a week that is its
  sums, each day from today on with its events, its work and the time still free for
  work, lists of what is on that day and of its free times, and lists of what is due
  next, until Sunday and after it; for a course draft, its sums and each day, with a
  list of what is on it
- When the student asks when something takes place, show its name and each of its times
  on a line of its own. For a task these are its planned work, what has no time yet, and
  its deadline
- Give the planner's own verdict on the week, and name what is due but waits for an
  estimate
- Take that estimate in the chat too, with what else the student says of the work, and
  propose the task that the planner's own form would make of it. When the student has
  named no length, ask for it, and never suggest one. A task gets a new length only the
  same way, so to "I need more time" the Coach asks how many hours it needs in all
- Change what the student has decided about work from a calendar or a syllabus: how long
  it takes, how important it is, how it may be split, where and from when on. Its name and
  its deadline stay as the calendar has them, and the Coach does not remove it. Say so,
  and that the planner can do it
- When the student says that a class or a work shift does not take place this time, propose
  to cancel it for the week on screen, also when it comes from a calendar. When they have
  given it up, propose to delete it. The card says which of the two it is: **Canceled this
  time, back the week after** or **Deleted for good**. What does not come back by itself,
  such as a meeting, cannot be canceled for one week, so say that it is deleted
- When a canceled class takes place after all, say that the student puts it back in the
  planner, and add no second one
- In the Course Planner, say that nothing can be canceled for one week, since its week
  stands for the whole semester
- When they did not do planned work, or only a part of it, say where in the planner they
  enter that
- Keep the numbers and times in those rows. The sentence above them has none of its own
- Show `Discussing: <item>` when a selected calendar block supplies context
- Refresh that label after a rename and clear it when the current calendar no
  longer contains the selected item; a later pronoun request must ask for
  clarification rather than expose an internal context error
- Render Answer, Clarification, Coach Change Proposal, Limitation, and Error as
  distinct states
- On the card of a change, list the fields that change, with both values, and say that
  the rest stays as it is; of a new or deleted item, list them all. Below them, say whether
  the week still fits and which of its numbers change. When nothing would change, ask
  what to change instead
- Write dates, times, lengths, priorities, places and states as the planner does, such as
  “Sat, Sep 19, 6:00 PM”, “1h 30m”, “Must do” and “At risk”
- Require Apply, Edit, or Cancel on every change proposal and offer one-step Undo
- Add no more than one lightweight deterministic campus-notebook message card per
  page, outside calendar cells and hidden when space is constrained

The contextual card is now implemented beside each planner summary. It uses an
explicit **Ask LoadLens** button instead of making the whole card clickable,
prefills a metric-specific question, clears stale selected-item context, and
never calls Claude merely because it rendered or opened. Decorative tape,
stickers, and notebook lines are CSS-only; secondary marks disappear below
820px and the compact mobile card removes its sticker.

### 4. Plan review

- Feasible, At Risk, or Infeasible state. A week that fits is **Feasible so far**
  while it has deadlines without an estimate, and the sentence beside the state says
  how many of them are not counted yet
- At Risk says what may not fit: “Required work fits, but it uses 45m of your
  protected reserve, and 1h of should-do work cannot fit before its deadline.” Work
  at less liked hours is a note below the sentence, in any state, with the hours that
  the Work Rhythm prefers: “2 blocks are outside 9 AM to 8 PM.”
- Scheduled versus available hours
- Both planner calendars and workload heatmaps use a consistent 6:00 AM to
  midnight timeline. This keeps early-morning and late-evening commitments
  visible without moving the timeline when Work Rhythm changes.
- Calendar bodies show 12 hours at a time and scroll vertically through the
  full timeline. Weekday headings remain pinned while the body scrolls.
- Unscheduled duration grouped by Must/Should/Could
- Peak daily flexible load, daily load spread, and active flexible-work days
- A “How does this plan fit your week?” review covering feasibility, load
  distribution, honored preferences, and unavoidable tradeoffs
- For an AI plan, a table with the student's wishes and the plan's numbers beside
  those of the local plan, and a list of what moved: each block with both times and
  what that changes, such as “Now within 9 AM to 8 PM” or “Comes later”. The
  first five are open and the rest fold away. LoadLens writes all of it from the
  two plans
- Each wish in the student's own words, with what LoadLens measured below it, such
  as “At most 1h of work on Friday”, and “Met” or the time that goes against it. A
  sentence names what LoadLens cannot plan for. Another says when LoadLens finds no
  plan that comes closer to the wishes, and what can make room
- Accept Plan button
- When an accepted plan exists, show a change summary before replacement

## Essential interaction states

- **Needs estimates:** Imported deadlines exist but cannot yet be scheduled.
- **Ready to plan:** All Must-task estimates required for the demo are confirmed.
- **Planning:** An AI plan is on its way. The plan on screen stays, and the student can go on working with it.
- **Plan proposed:** Results await approval.
- **Plan accepted:** Current approved arrangement is visible.
- The plan review appears as a full-width responsive card grid beneath the
  calendar rather than a tall right rail. The review and the student's
  decision are prominent; preference, estimates, and tradeoffs form a balanced
  second row.
- **Choose this schedule** records the displayed proposal as the student's chosen schedule so later replans can be compared with it. It does not register courses or update Canvas.
  The card speaks of choosing and not of saving, because LoadLens saves every change by itself.
  Future edits and replans remain separate proposals until the student chooses
  a replacement.
- **Inputs changed:** Accepted plan remains intact; replanning is available.
- **AI unavailable:** Manual entry remains functional, and the plan on screen stays reviewable.
- **Plan engine:** Every load and every edit plans with the local scheduler,
  which works without AI. An AI plan is requested only from **Plan with AI**.
  The plan heading names the engine that built the plan on screen. An AI request
  that fails changes nothing on the calendar, never blocks edits or replans, and
  an AI plan from before stays.
- **Waiting for an AI plan:** The local plan stays on screen and can be edited.
  An edit, a replan or **Load the newer week** ends the request, which the marker
  says, so an answer never lands on a week it was not made for. Work that begins
  before the answer can be here stays where it is. When other work has started by
  then, as on a computer that slept, the answer is not used, and the marker says so.
- **AI plan on screen:** Each block that starts at another time than in the local
  plan has a purple corner, and its name says where it was. The list view says it
  in words. **Use the local plan** brings back the plan that was on screen before,
  without asking a model, and puts the keyboard focus on **Plan with AI**. When work
  has started in the AI plan since, the local scheduler plans what is left again,
  and the marker says that. When the student has
  changed their wishes since, the marker says so, and the next request is for a
  first plan with the new wishes, not for another one with the old.
- **AI Notice:** The first use of **Plan with AI**, the Coach or the task parser
  shows what each of them sends to an AI model, who receives it and how long they
  keep it. **Turn on AI** goes on with what the student wanted, and **Not now**
  leaves everything as it was, also a form that is open below the notice. A card
  at the end of both planners says whether AI is on, shows the notice again and
  turns AI off, which ends what the AI works on, in every open tab, and says so
  there. Without an AI provider there is neither notice nor card.
- **Signing in:** Google shows the student's accounts, and comes back to the planner
  that was on screen. What this browser had saved is then in the account. When the
  account has a week or a draft of its own, that one opens, and a card says that this
  browser has another, when it last changed, and offers to use it or delete it, each
  after a question. The card is gone while the account's own plan does not load or is
  behind. An account that is connected to Canvas stays connected to the
  same calendar. **Cancel** at Google changes nothing, and a sign-in that fails is
  said once, with the button to try again.
- **Signed out:** Nothing of the account stays in the browser. The planner opens as
  in a new one, or on the plan that this browser had kept, AI is off until somebody
  turns it on, and other open tabs load again.
- **Week under way:** A replan, an AI plan, a Coach change and its Undo move
  only work that has not started. Started work stays where it was and counts
  as done, which the plan review says for both kinds of plan. In the calendar, a
  block that is over has a check mark.
  **Plan with AI** is off once no work is left. The verdict, the numbers, the
  card beside the title and the Coach describe the rest of the week and follow
  the clock while the page stays open, without saving anything.
- **Work that was not done:** A started block opens the task's editor with a line that
  LoadLens counts it as done. **I did not do it** puts its minutes back into the week,
  and **I did only** a part of it puts the others back, by the quarter hour. While the
  work goes on, the parts end with the time that has passed. A notice at the bottom of
  the window says what no longer counts as done and offers **Undo** until the next
  change. An event on top of a block in progress is named under "What needs attention",
  where one press ends the work in time for it.
- **Week over:** A week that ends while the page is open stays on screen, and
  nothing changes or is saved until the student chooses **Start the new week**.
  An AI plan request that is still running and the Coach's Undo belong to the
  week before and end with it. The Coach and the task form send no AI request
  about a week that is over; a task added to it by hand comes along when its
  deadline is later. The demo week never ends.
- **Coach at work:** The messages say so, count the seconds, and after 10 of them
  name the longest that an answer can take. The student can write the next message
  meanwhile and send it once the answer is here. **Stop** takes the question back
  and ends the request on the server. **Retry** asks it again, and is there only
  when that can help, so not after an answer that was too long. A question goes
  on while the drawer is closed or the other planner is open. The answer comes as a
  whole, because LoadLens checks it before it shows any of it.
- **Enter in the Coach:** It sends the message, but not while it ends a word in an
  input method, as for Chinese or Japanese. Shift and Enter start a new line.
- **Week by keyboard:** Each week grid is one stop of the Tab key, at the item where
  the student was last. The arrow keys go up and down through a day, and left and
  right to the same time of another day. Enter does what a click does. While the
  focus is in a week, a line at the bottom of the window names the arrow keys.
- **Buttons that go away when pressed:** The keyboard focus moves on to the closest
  part around them that is still there: in a week to the item that is at this time
  now, from a row to its card, in the Coach to the messages, and otherwise to the
  title of the planner. A notice with **Undo** comes first. **Stop** leads to the
  message field, and the guide's last step to the estimates.
- **Coach unavailable:** The drawer shows a concise error, makes no calendar
  change, and leaves every local planning interaction available.
- **Conversation target:** The Coach may resolve a pronoun from the newest 20
  messages only when one exact current calendar title is a unique safe match.
  An exact-time event move with no explicit end time stays in clarification.
- **Proposal actions:** Apply, Edit, and Cancel remain in a fixed decision bar
  above the composer while the longer validated preview scrolls independently.

## Example Claude interaction

Student input:

> Study six hours for Thursday's database exam, starting Monday, in sessions of at least 90 minutes. This is a must-do task.

Editable draft:

- Title: Study for database exam
- Earliest start: Monday
- Deadline: Thursday exam start
- Duration: 6 hours
- Priority: Must
- Splittable: Yes
- Minimum block: 90 minutes

The student confirms or edits these fields before scheduling.

## Accessibility requirements

- Do not communicate feasibility or occupancy through color alone.
- Heatmap blocks must have readable labels and keyboard focus.
- Provide a list representation of the proposed plan.
- Give every button of a page a name of its own, which for a block of a week says
  its day and its times.
- Make everything in a week grid at least 24 pixels wide and high.
- Use text and icons for Feasible, At Risk, and Infeasible.
- Maintain sufficient contrast and visible focus states.

## Competition demo narrative

1. Begin in Weekly Planner, choose **Load demo week**, and identify the
   feasibility verdict, Weekly Breathing Room, Workload Balance Gap, and
   Schedule/Workload Heatmap toggle.
2. Use the deterministic message card to open LoadLens Coach, then send “What is
   my busiest day?” Show that the answer cites current planner facts.
3. Select Groceries and request one bounded change. Show the resolved task name,
   current versus proposed fields, deterministic workload effects, and Apply,
   Edit, and Cancel controls.
4. Apply the change. Point out that LoadLens replans and saves only after the
   student confirms, then use Undo to restore the sample.
5. Switch to Course Planner, open Data Structures, and ask to move it. Show the
   read-only Limitation for official registration data.
6. Close with the boundary: Claude interprets language; LoadLens validates
   feasibility, permissions, impacts, stale state, and persistence; the student
   authorizes every write.

The complete timed script, exact prompts, reset procedure, fallback path, and
judge questions are in the [demo and operator handoff](./demo-handoff.md).
